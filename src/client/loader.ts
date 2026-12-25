import { groupStories, toStory, type Story } from "../shared/stories.ts";
import type { Article, NewsResponse, TopResponse } from "../shared/types.ts";
import { ApiError, fetchNews, fetchQuick, fetchTop, fetchTranslations } from "./api.ts";
import { isForeign, sameStory, type State } from "./state.ts";

const AUTO_RETRIES = 3;
const LIVE_MS = 2 * 60_000;

export interface LoaderEvents {
  /** Something on the page changed. keepPlace is set when the list should not jump. */
  render: (keepPlace: boolean) => void;
  /** Only headlines changed. */
  headlines: () => void;
  /** Newer articles are waiting to be shown. Empty when there are none. */
  waiting: (label: string) => void;
  /** New results are on screen. */
  shown: () => void;
}

/** Fetches what the page shows, and watches for more. */
export class Loader {
  private readonly state: State;
  private readonly events: LoaderEvents;
  private current: AbortController | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private showWaiting: (() => void) | null = null;

  constructor(state: State, events: LoaderEvents) {
    this.state = state;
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
    state.loading = true;
    state.adding = false;
    state.translating = false;
    state.failure = null;
    if (!keep) state.focus = null;
    this.events.render(keep);

    try {
      if (state.view === "home") {
        const top = await fetchTop(signal);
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

  private showTop(top: TopResponse, keepPlace: boolean): void {
    const { state } = this;
    const chosen = state.stories.find((s) => s.key === state.focus);
    state.stories = top.stories.map((articles) => toStory(articles));
    this.keepChosen(chosen);
    state.at = null;
    state.hours = top.hours;
    state.data = {
      query: { q: "", timespan: "", country: null },
      fetchedAt: top.fetchedAt,
      sample: top.sample,
      stale: false,
      translates: false,
      pending: false,
      capped: false,
      coveredFrom: null,
      articles: top.stories.flat(),
    };
    state.loading = false;
    this.events.render(keepPlace);
  }

  private setData(data: NewsResponse | null): void {
    const { state } = this;
    const chosen = state.stories.find((s) => s.key === state.focus);
    state.data = data;
    state.stories = data ? groupStories(data.articles) : [];
    this.keepChosen(chosen);
  }

  private clearFilters(): void {
    this.state.language = null;
    this.state.at = null;
  }

  /** A story can gain an earlier report, and so a new key, while it is on show. */
  private keepChosen(chosen: Story | undefined): void {
    const { state } = this;
    if (chosen) state.focus = sameStory(state.stories, chosen)?.key ?? null;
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
        const top = await fetchTop(current.signal);
        if (current.signal.aborted || top.fetchedAt <= state.data.fetchedAt) return;
        const known = new Set(state.data.articles.map((a) => a.url));
        const count = top.stories.filter((s) => !s.some((a) => known.has(a.url))).length;
        this.setWaiting(count === 0 ? "" : `Show ${count} new ${count === 1 ? "story" : "stories"}`, () => this.showTop(top, false));
        return;
      }
      const latest = await fetchQuick(state.query, current.signal);
      if (current.signal.aborted || !latest) return;
      const fresh = newArticles(state.data.articles, latest.articles);
      this.setWaiting(
        fresh.length === 0 ? "" : `Show ${fresh.length} new ${fresh.length === 1 ? "article" : "articles"}`,
        () => {
          const { data } = state;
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
      await fetchTranslations(state.query, signal, (batch) => {
        for (const { url, title } of batch) state.translations.set(url, title);
        this.events.headlines();
      });
    } catch (error) {
      if (!signal.aborted) console.warn("Headlines could not be translated.", error);
    }
    if (signal.aborted) return;
    state.translating = false;
    this.events.headlines();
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
