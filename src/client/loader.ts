import type { Section } from "../shared/sections.ts";
import { groupStories, toStory, type Story } from "../shared/stories.ts";
import type { Article, NewsResponse, StoryResponse, TopResponse } from "../shared/types.ts";
import { ApiError, fetchNews, fetchQuick, fetchStory, fetchTop, fetchTranslations } from "./api.ts";
import { editionUpdates, reconcileNews, REPORT_CHANGES, searchChanges, topChanges } from "./live.ts";
export { newArticles } from "./live.ts";
import { idOf, storyIn } from "../shared/links.ts";
import type { Outlets } from "./prefs.ts";
import { candidates, isForeign, sameStory, type State } from "./state.ts";

const AUTO_RETRIES = 3;
const LIVE_MS = 2 * 60_000;
/** Summaries translated for one story. */
const SUMMARIES = 12;

export interface LoaderEvents {
  /** Something on the page changed. keepPlace is set when the list should not jump. */
  render: (keepPlace: boolean) => void;
  /** Only headlines changed. */
  headlines: () => void;
  /** Newer articles are waiting to be shown. Empty when there are none. */
  waiting: (label: string) => void;
  /** The page of a story has come. This is its proper address. */
  opened: (path: string) => void;
  /** New results are on screen. */
  shown: () => void;
}

/** Fetches what the page shows, and watches for more. */
export class Loader {
  private readonly state: State;
  private readonly events: LoaderEvents;
  private current: AbortController | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Only in-flight requests. Successful translations live with the active articles. */
  private asked = new Set<string>();
  private translating: AbortController | null = null;
  private checking?: AbortController;
  private stream?: EventSource;
  private ping = 0;
  private signalled?: string;
  private next?: TopResponse;
  private active = new Map<string, Article>();
  private showWaiting: (() => void) | null = null;
  private readonly outlets: Outlets;
  /** Everything received, with the outlets that are hidden. */
  private page: StoryResponse | null = null;
  private paging: AbortController | null = null;
  private received: { top: TopResponse } | { news: NewsResponse } | null = null;

  constructor(state: State, outlets: Outlets, events: LoaderEvents) {
    this.state = state;
    this.outlets = outlets;
    this.events = events;
    // The stream sends a heartbeat every 20 seconds. Keep polling on
    // older browsers, in search, and if an intermediary buffers the stream.
    setInterval(() => {
      if (!this.stream || Date.now() - this.ping > 45_000) void this.check();
    }, LIVE_MS);
    let away = Date.now();
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        away = Date.now();
        this.disconnect();
      } else {
        this.watch();
        if (Date.now() - away > LIVE_MS) void this.check();
      }
    });
    window.addEventListener("pagehide", () => this.disconnect());
    window.addEventListener("pageshow", () => this.watch());
  }

  async load({ refresh = false, keep = false, attempt = 0 } = {}): Promise<void> {
    const { state } = this;
    clearTimeout(this.retryTimer);
    // A newer search replaces one still running.
    this.disconnect();
    this.next = undefined;
    state.updates = undefined;
    this.current?.abort();
    this.translating?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    this.current = controller;
    this.setWaiting("", null);
    this.asked = new Set();
    if (!keep) {
      this.received = null;
      this.retain([]);
    }
    state.loading = true;
    state.adding = false;
    state.translating = false;
    state.failure = null;
    // A story with a page of its own does not need the list.
    if (!keep && !(state.page && state.reading)) Object.assign(state, { focus: null, reading: false, hover: null });
    this.events.render(keep);

    try {
      if (state.view === "home") {
        const top = await fetchTop(this.section(), signal);
        if (signal.aborted) return;
        if (!keep) this.clearFilters();
        this.showTop(top, keep);
        return;
      }
      if (state.invalidFilters) throw new ApiError({ code: "bad_request", message: state.invalidFilters });
      const data = await fetchNews(state.query, { refresh, wait: false }, signal);
      if (signal.aborted) return;
      if (!keep) state.language = null;
      state.at = null;
      // With nothing found yet, keep the page in its loading state.
      this.show(data.pending && data.articles.length === 0 ? null : data, keep);
      if (data.pending) await this.addFullResults(refresh, signal);
    } catch (error) {
      if (signal.aborted) return;
      this.fail(error, () => void this.load({ refresh, keep, attempt: attempt + 1 }), attempt);
      // Results for another search would be misleading under this one's name.
      if (!keep) this.setData(null);
      state.loading = false;
      this.events.render(keep);
    }
  }

  /** Show a story that came with the page. */
  embed(page: StoryResponse): void {
    this.page = page;
    this.regroup();
    // A permanent address may be named for an outlet that has aged
    // out of coverage. Keep the canonical server ID when available.
    if (this.state.wanted && this.state.page) this.state.wanted = this.state.pageId ?? idOf(this.state.page.key);
  }

  /** Fetch a story by the name in its address, with every report since it began. */
  async open(id: string): Promise<void> {
    const { state } = this;
    if (this.page && storyIn(this.page.path) === id) return;
    this.close();
    const { signal } = (this.paging = new AbortController());
    state.paging = true;
    try {
      const page = await fetchStory(id, signal);
      if (signal.aborted) return;
      state.paging = false;
      if (!page) return this.events.render(true);
      this.embed(page);
      this.events.opened(page.path);
      this.events.render(true);
    } catch (error) {
      if (signal.aborted) return;
      state.paging = false;
      if (!(error instanceof ApiError)) console.error(error);
      this.events.render(true);
    }
  }

  /** Leave the page of a story. */
  close(): void {
    this.paging?.abort();
    // Discard a permanent page's local preview before returning to the
    // current edition, where its oldest source may have been regrouped.
    if (this.page) {
      const top = this.received && "top" in this.received && !this.outlets.all("hide").length ? this.received.top : undefined;
      this.state.previews = top?.previews;
    }
    this.page = null;
    Object.assign(this.state, { page: null, pageId: null, paging: false });
  }

  /** Wait for GDELT's own search, which can take a minute, and add what it finds. */
  private async addFullResults(refresh: boolean, signal: AbortSignal, attempt = 0): Promise<void> {
    const { state } = this;
    state.adding = true;
    state.loading = state.data === null;
    state.failure = null;
    this.events.render(true);
    try {
      const data = await fetchNews(state.query, { refresh, wait: true }, signal);
      if (signal.aborted) return;
      state.adding = false;
      this.show(data, true);
    } catch (error) {
      if (signal.aborted) return;
      state.adding = false;
      state.loading = false;
      this.fail(error, () => void this.addFullResults(refresh, signal, attempt + 1), attempt);
      this.events.render(true);
    }
  }

  private show(data: NewsResponse | null, keepPlace: boolean): void {
    this.setData(data);
    this.state.loading = data === null;
    this.events.render(keepPlace);
    if (!data) return;
    this.events.shown();
    void this.translate();
  }

  /** Saved stories are shown with what the top stories have added to them. */
  private section(): Section | null {
    const { tab } = this.state;
    return tab === "top" || tab === "saved" ? null : tab;
  }

  private showTop(top: TopResponse, keepPlace: boolean): void {
    const { state } = this;
    this.received = { top };
    this.next = undefined;
    state.at = null;
    state.hours = top.hours;
    state.loading = false;
    this.regroup();
    this.events.render(keepPlace);
    this.watch();
  }

  private setData(news: NewsResponse | null): void {
    this.received = news && { news };
    this.retain(news?.articles ?? []);
    this.regroup();
  }

  private retain(articles: Article[]): void {
    const previous = this.active;
    this.active = new Map(articles.map((a) => [a.url, a]));
    const { translations, summaries, originals } = this.state;
    for (const [url, old] of previous) {
      const next = this.active.get(url);
      if (!next || old.language !== next.language || old.title !== next.title) translations.delete(url);
      if (!next || old.language !== next.language || old.summary !== next.summary) summaries.delete(url);
      if (!next) originals.delete(url);
    }
  }

  /** Work out the stories from what was received, without the outlets that are hidden. */
  regroup(): void {
    const { state, received } = this;
    const chosen = candidates(state).find((s) => s.key === state.focus);
    const own = this.visible(this.page?.articles ?? []);
    state.page = own.length > 0 ? toStory(own, this.prefers) : null;
    state.pageId = this.page ? storyIn(this.page.path) : null;
    state.storyIds = undefined;
    state.previews = undefined;
    state.highlights = undefined;
    if (received && "top" in received) {
      const { fetchedAt, sample } = received.top;
      if (!this.outlets.all("hide").length) {
        state.storyIds = received.top.storyIds;
        state.previews = received.top.previews;
        state.highlights = received.top.highlights;
      }
      const stories = received.top.stories.map(this.visible).filter((articles) => articles.length > 0);
      state.stories = stories.map((articles) => toStory(articles, this.prefers));
      const rest = { stale: false, translates: false, pending: false, capped: false, coveredFrom: null };
      state.data = { query: { q: "", timespan: "", country: null }, fetchedAt, sample, ...rest, articles: stories.flat() };
      this.updateEdition(received.top);
    } else {
      const news = received?.news;
      state.data = news ? { ...news, articles: this.visible(news.articles) } : null;
      state.stories = state.data ? groupStories(state.data.articles, state.groupLanguages && state.english ? state.translations : undefined).map((s) => (s.articles.length > 1 ? toStory(s.articles, this.prefers) : s)) : [];
    }
    if (state.page && this.page?.preview && !this.outlets.all("hide").length) {
      const key = idOf(state.page.key);
      state.previews = { ...state.previews, [key]: this.page.preview };
    }
    this.keepChosen(chosen);
  }

  private readonly visible = (articles: Article[]): Article[] => articles.filter((a) => this.outlets.of(a.domain) !== "hide");
  readonly prefers = (article: Article): boolean => this.outlets.of(article.domain) === "prefer";

  private clearFilters(): void {
    this.state.language = null;
    this.state.at = null;
  }

  /** A story can gain an earlier report, and so a new key, while it is on show. */
  private keepChosen(chosen: Story | undefined): void {
    const { state } = this;
    if (!chosen) return;
    state.focus = sameStory(candidates(state), chosen)?.key ?? null;
    if (state.focus === null) state.reading = false;
  }

  /** Record a failure, and try again later if GDELT is only busy: its limit often clears within a minute. */
  private fail(error: unknown, again: () => void, attempt: number): void {
    const { state } = this;
    state.failure =
      error instanceof ApiError ? error.failure : { code: "internal", message: "The page could not read the reply." };
    if (!(error instanceof ApiError)) console.error(error);
    const wait = "retryAfter" in state.failure ? state.failure.retryAfter : undefined;
    state.retrying = state.failure.code === "upstream_busy" && wait !== undefined && attempt < AUTO_RETRIES;
    if (state.retrying && wait !== undefined) this.retryTimer = setTimeout(again, wait * 1000);
  }

  // ---- Live updates --------------------------------------------------------

  private disconnect(): void {
    this.stream?.close();
    this.stream = undefined;
    this.signalled = undefined;
    this.ping = 0;
  }

  private version(): string | undefined {
    return this.next?.live ?? (this.received && "top" in this.received ? this.received.top.live : undefined);
  }

  private watch(): void {
    if (document.hidden || this.stream || this.state.loading || !this.version() ||
        this.state.tab === "saved" || typeof EventSource === "undefined") return;
    let stream: EventSource;
    try {
      stream = this.stream = new EventSource("/api/top/live");
    } catch {
      // Some embedded browsers expose EventSource but disallow connections.
      return;
    }
    stream.onmessage = ({ data }) => {
      if (stream !== this.stream || !data) return;
      this.ping = Date.now();
      if (data === this.version()) return;
      if (this.checking === this.current) this.signalled = data;
      else void this.check();
    };
    stream.onerror = () => {
      if (stream === this.stream) this.ping = 0;
    };
  }

  /** Keep each permanent story address, but omit previews and section
   * highlights that could include reporting from a hidden publisher. */
  private visibleTop(top: TopResponse): TopResponse {
    if (!this.outlets.all("hide").length) return top;
    const stories: Article[][] = [];
    const storyIds: Record<string, string> = {};
    for (const group of top.stories) {
      const visible = this.visible(group);
      if (!visible.length) continue;
      const key = idOf(group.at(-1)!.url);
      storyIds[idOf(visible.at(-1)!.url)] = top.storyIds?.[key] ?? top.previews?.[key]?.id ?? key;
      stories.push(visible);
    }
    return { ...top, stories, storyIds, previews: undefined, highlights: undefined };
  }

  private updateEdition(current: TopResponse): void {
    const { state, next } = this;
    const before = this.visibleTop(current);
    const latest = next ? this.visibleTop(next) : before;
    state.updates = editionUpdates(latest, next ? before : undefined, this.prefers, state.updates);
    if (!next) return;
    const newer = next.fetchedAt > current.fetchedAt;
    const moved = newer && state.rank === "top" && !state.country && !state.window && state.at === null && (
      latest.stories.slice(0, 5).some((group, i) => group.at(-1)?.url !== state.stories[i]?.key) ||
      latest.highlights?.some((lead, i) => lead.story !== state.highlights?.[i]?.story)
    );
    const reports = state.updates.some((row) => row.pending && row.report);
    const addedLead = state.updates.some((row) => row.pending && row.kind === "lead");
    const changes = newer ? topChanges(before.stories.flat(), latest.stories) : "";
    const label = changes || (moved || addedLead ? "Show the latest edition" : reports ? REPORT_CHANGES : "");
    this.setWaiting(label, () => this.showTop(next, false));
  }

  /** Refresh the live column, leaving the main list under the reader's control. */
  async check(): Promise<void> {
    const { state, current } = this;
    if (!current || this.checking === current || document.hidden || state.loading || state.adding || !state.data ||
        (state.view === "search" && state.query.range)) return;
    this.checking = current;
    try {
      if (state.view === "home") {
        const signal = AbortSignal.any([current.signal, AbortSignal.timeout(20_000)]);
        const top = await fetchTop(this.section(), signal);
        if (signal.aborted || !this.received || !("top" in this.received) ||
            top.fetchedAt < (this.next?.fetchedAt ?? state.data.fetchedAt)) return;
        if (top.live && top.live === this.version()) return;
        this.next = top;
        this.updateEdition(this.received.top);
        this.watch();
        return;
      }
      const latest = await fetchQuick(state.query, current.signal);
      if (current.signal.aborted || !this.received || !("news" in this.received)) return;
      const previous = this.received.news;
      // A 204 means the upstream answer aged out. Existing results can
      // still expire, even without an archive or another reader searching.
      const reconcile = () => reconcileNews(previous, latest ?? previous, state.query.timespan, Date.now());
      const next = this.visible(reconcile().articles);
      this.setWaiting(searchChanges(state.data.articles, next), () => this.show(reconcile(), false));
    } catch {
      // A heartbeat or fallback poll will try again. Leave the current list intact.
    } finally {
      if (this.checking === current) {
        this.checking = undefined;
        const version = this.signalled;
        this.signalled = undefined;
        if (version && version !== this.version() && !current.signal.aborted) void this.check();
      }
    }
  }

  /** Put the waiting articles on the page. */
  reveal(): void {
    const show = this.showWaiting;
    this.setWaiting("", null);
    show?.();
  }

  private setWaiting(label: string, show: (() => void) | null): void {
    this.showWaiting = label ? show : null;
    this.events.waiting(label);
  }

  // ---- Translation ---------------------------------------------------------

  retranslate(): void {
    if (!this.state.translating && this.current) void this.translate();
  }

  /** Fetch English headlines. The page is complete without them, so failures only leave the originals. */
  private async translate(): Promise<void> {
    this.translating?.abort();
    const { state } = this;
    state.translating = false;
    if (!state.english || !state.data?.translates || !hasForeign(state.data.articles)) return;
    // A new load and a replacement batch both cancel this request.
    this.translating = new AbortController();
    const { signal } = this.translating;
    state.translating = true;
    this.events.headlines();
    try {
      await fetchTranslations(state.query, [], signal, (batch) => {
        if (signal.aborted) return;
        for (const { url, text } of batch) if (this.active.has(url)) state.translations.set(url, text);
        this.events.headlines();
      });
    } catch (error) {
      if (!signal.aborted) console.warn("Headlines could not be translated.", error);
    }
    if (signal.aborted) return;
    state.translating = false;
    if (state.groupLanguages) this.regroup();
    this.events.headlines();
  }

  /** Fetch English summaries for the story being read. */
  async translateSummaries(articles: Article[]): Promise<void> {
    const { state, current } = this;
    const asked = this.asked;
    const wanted = articles.filter((a) => isForeign(a) && a.summary && !asked.has(a.url) && !state.summaries.has(a.url)).slice(0, SUMMARIES);
    if (wanted.length === 0 || !state.english || !state.data?.translates || state.view !== "search" || !current) return;
    const requested = new Map(wanted.map((a) => [a.url, a]));
    for (const { url } of wanted) asked.add(url);
    try {
      await fetchTranslations(state.query, wanted.map((a) => a.url), current.signal, (batch) => {
        if (current.signal.aborted) return;
        for (const { url, text } of batch) {
          const active = this.active.get(url);
          const source = requested.get(url);
          if (active && source && active.summary === source.summary && active.language === source.language) state.summaries.set(url, text);
        }
        this.events.headlines();
      });
    } catch (error) {
      if (!current.signal.aborted) console.warn("Summaries could not be translated.", error);
    } finally {
      for (const { url } of wanted) asked.delete(url);
    }
  }
}

export const hasForeign = (articles: Article[]): boolean =>
  articles.some(isForeign);

/** A report from another country must not advance the cursor for a saved country search. */
export function newestSeen({ stories, country }: Pick<State, "stories" | "country">): number {
  let newest = 0;
  for (const { articles } of stories) {
    const match = country ? articles.find((a) => a.country === country) : articles[0];
    newest = Math.max(newest, match?.seenAt ?? 0);
  }
  return newest;
}
