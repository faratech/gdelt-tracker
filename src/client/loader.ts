import type { Section } from "../shared/sections.ts";
import { groupStories, toStory, type Story } from "../shared/stories.ts";
import type { Article, NewsResponse, StoryResponse, TopResponse } from "../shared/types.ts";
import { ApiError, fetchNews, fetchQuick, fetchStory, fetchTop, fetchTranslations } from "./api.ts";
import { idOf } from "../shared/links.ts";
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
  /** Articles whose summaries were asked for. */
  private readonly asked = new Set<string>();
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
    setInterval(() => void this.check(), LIVE_MS);
    let checked = Date.now();
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) checked = Date.now();
      else if (Date.now() - checked > LIVE_MS) void this.check();
    });
  }

  async load({ refresh = false, keep = false, attempt = 0 } = {}): Promise<void> {
    const { state } = this;
    clearTimeout(this.retryTimer);
    // A newer search replaces one still running.
    this.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    this.current = controller;
    this.setWaiting("", null);
    if (!keep) this.received = null;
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
      const data = await fetchNews(state.query, { refresh, wait: false }, signal);
      if (signal.aborted) return;
      if (!keep) state.language = null;
      state.at = null;
      // With nothing found yet, keep the page in its loading state.
      this.show(data.pending && data.articles.length === 0 ? null : data, signal, keep);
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
  }

  /** Fetch a story by the name in its address, with every report since it began. */
  async open(id: string): Promise<void> {
    const { state } = this;
    if (this.page?.articles.some((a) => idOf(a.url) === id)) return;
    this.close();
    const { signal } = (this.paging = new AbortController());
    state.paging = true;
    try {
      const page = await fetchStory(id, signal);
      if (signal.aborted || !page) return;
      state.paging = false;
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
    this.page = null;
    Object.assign(this.state, { page: null, paging: false });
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
      this.show(data, signal, true);
    } catch (error) {
      if (signal.aborted) return;
      state.adding = false;
      state.loading = false;
      this.fail(error, () => void this.addFullResults(refresh, signal, attempt + 1), attempt);
      this.events.render(true);
    }
  }

  private show(data: NewsResponse | null, signal: AbortSignal, keepPlace: boolean): void {
    this.setData(data);
    this.state.loading = data === null;
    this.events.render(keepPlace);
    if (!data) return;
    this.events.shown();
    void this.translate(signal);
  }

  /** Saved stories are shown with what the top stories have added to them. */
  private section(): Section | null {
    const { tab } = this.state;
    return tab === "top" || tab === "saved" ? null : tab;
  }

  private showTop(top: TopResponse, keepPlace: boolean): void {
    const { state } = this;
    this.received = { top };
    state.at = null;
    state.hours = top.hours;
    state.loading = false;
    this.regroup();
    this.events.render(keepPlace);
  }

  private setData(news: NewsResponse | null): void {
    this.received = news && { news };
    this.regroup();
  }

  /** Work out the stories from what was received, without the outlets that are hidden. */
  regroup(): void {
    const { state, received } = this;
    const chosen = candidates(state).find((s) => s.key === state.focus);
    const own = this.visible(this.page?.articles ?? []);
    state.page = own.length > 0 ? toStory(own, this.prefers) : null;
    if (received && "top" in received) {
      const { fetchedAt, sample } = received.top;
      const stories = received.top.stories.map(this.visible).filter((articles) => articles.length > 0);
      state.stories = stories.map((articles) => toStory(articles, this.prefers));
      const rest = { stale: false, translates: false, pending: false, capped: false, coveredFrom: null };
      state.data = { query: { q: "", timespan: "", country: null }, fetchedAt, sample, ...rest, articles: stories.flat() };
    } else {
      const news = received?.news;
      state.data = news ? { ...news, articles: this.visible(news.articles) } : null;
      state.stories = state.data ? groupStories(state.data.articles).map((s) => (s.articles.length > 1 ? toStory(s.articles, this.prefers) : s)) : [];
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

  /** Look for newer articles. They wait for a click, so that nothing moves while someone reads. */
  async check(): Promise<void> {
    const { state, current } = this;
    if (document.hidden || state.loading || state.adding || !state.data || !current) return;
    try {
      if (state.view === "home") {
        const top = await fetchTop(this.section(), current.signal);
        if (current.signal.aborted || top.fetchedAt <= state.data.fetchedAt) return;
        const known = new Set(state.data.articles.map((a) => a.url));
        const count = top.stories.map(this.visible).filter((s) => s.length > 0 && !s.some((a) => known.has(a.url))).length;
        this.setWaiting(count === 0 ? "" : `Show ${count} new ${count === 1 ? "story" : "stories"}`, () => this.showTop(top, false));
        return;
      }
      const latest = await fetchQuick(state.query, current.signal);
      if (current.signal.aborted || !latest) return;
      const fresh = newArticles(state.data.articles, this.visible(latest.articles));
      this.setWaiting(
        fresh.length === 0 ? "" : `Show ${fresh.length} new ${fresh.length === 1 ? "article" : "articles"}`,
        () => {
          const data = this.received && "news" in this.received ? this.received.news : null;
          if (!data) return;
          const joined = { ...data, fetchedAt: latest.fetchedAt, articles: [...fresh, ...data.articles] };
          this.show(joined, current.signal, false);
        },
      );
    } catch {
      // It is tried again in two minutes, and what is on the page still holds.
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
    if (!this.state.translating && this.current) void this.translate(this.current.signal);
  }

  /** Fetch English headlines. The page is complete without them, so failures only leave the originals. */
  private async translate(signal: AbortSignal): Promise<void> {
    const { state } = this;
    if (!state.english || !state.data?.translates || !hasForeign(state.data.articles)) return;
    state.translating = true;
    this.events.headlines();
    try {
      await fetchTranslations(state.query, [], signal, (batch) => {
        for (const { url, text } of batch) state.translations.set(url, text);
        this.events.headlines();
      });
    } catch (error) {
      if (!signal.aborted) console.warn("Headlines could not be translated.", error);
    }
    if (signal.aborted) return;
    state.translating = false;
    this.events.headlines();
  }

  /** Fetch English summaries for the story being read. */
  async translateSummaries(articles: Article[]): Promise<void> {
    const { state, current } = this;
    const wanted = articles.filter((a) => isForeign(a) && a.summary && !this.asked.has(a.url)).slice(0, SUMMARIES);
    if (wanted.length === 0 || !state.english || !state.data?.translates || state.view !== "search" || !current) return;
    for (const { url } of wanted) this.asked.add(url);
    try {
      await fetchTranslations(state.query, wanted.map((a) => a.url), current.signal, (batch) => {
        for (const { url, text } of batch) state.summaries.set(url, text);
        this.events.headlines();
      });
    } catch (error) {
      for (const { url } of wanted) this.asked.delete(url);
      if (!current.signal.aborted) console.warn("Summaries could not be translated.", error);
    }
  }
}

export const hasForeign = (articles: Article[]): boolean =>
  articles.some(isForeign);

/** Articles in the second list that are not in the first, by address or by headline. */
export function newArticles(known: Article[], latest: Article[]): Article[] {
  const urls = new Set(known.map((a) => a.url));
  const titles = new Set(known.map((a) => `${a.domain} ${a.title.toLowerCase()}`));
  return latest.filter((a) => !urls.has(a.url) && !titles.has(`${a.domain} ${a.title.toLowerCase()}`));
}

export const newestSeen = (stories: Story[]): number =>
  Math.max(0, ...stories.map((s) => s.articles[0]?.seenAt ?? 0));
