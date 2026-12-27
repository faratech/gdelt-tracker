import { keywordProblem, paramsFromQuery, queryFromParams, queryKey, type SearchQuery } from "../shared/query.ts";
import { isTimespan } from "../shared/time.ts";
import { searchFilters } from "../shared/search.ts";
import { toStory, type Story } from "../shared/stories.ts";
import type { Article, CountsResponse, PublisherCounts, Topic } from "../shared/types.ts";
import { fetchTopics } from "./api.ts";
import { storage } from "./dom.ts";
import type { Outlets } from "./prefs.ts";

export interface Saved {
  query: SearchQuery;
  /** The newest article shown when this search was last looked at. */
  seen: number;
  /** Articles since then. Null if not known. */
  fresh: number | null;
  /** New reports needed for an in-app alert. Zero turns alerts off. */
  threshold: number;
  /** Its newest stories, once the home page has asked for them. */
  topic: Topic | null;
}

/** Searches shown with their stories on the home page. */
const ON_HOME = 6;

export const MAX_SAVED = 20;
const KEY = "saved";

/** Searches kept in this browser, newest first. */
export class SavedSearches {
  private list: Saved[] = read();
  private readonly outlets: Outlets;
  onChange: () => void = () => undefined;

  constructor(outlets: Outlets) {
    this.outlets = outlets;
    // Another tab may change them.
    window.addEventListener("storage", (event) => {
      if (event.key !== KEY) return;
      this.list = read();
      this.onChange();
    });
  }

  all(): readonly Saved[] {
    return this.list;
  }

  /** Detach pending counts collected under the previous preferences. */
  resetOutlets(): void {
    this.list = this.list.map((item) => ({ ...item, fresh: null, topic: null }));
    this.onChange();
  }

  private request(asked: Saved[]): URLSearchParams {
    const params = toParams(asked);
    if (this.outlets.all("hide").length) params.set("byPublisher", "1");
    return params;
  }

  private visibleCount(total: number | null | undefined, counts?: PublisherCounts | null): number | null {
    if (!counts) return total ?? null;
    return counts.reduce((n, [domain, count]) => this.outlets.of(domain) === "hide" ? n : n + count, 0);
  }

  private visibleTopic(topic: Topic): Topic {
    const stories = topic.stories.flatMap((story) => {
      const articles = story.articles.filter((a) => this.outlets.of(a.domain) !== "hide");
      if (!articles.length) return [];
      const preferred = articles.findIndex((a) => this.outlets.of(a.domain) === "prefer");
      if (preferred > 0) articles.unshift(...articles.splice(preferred, 1));
      const outlets = story.publishers?.filter((d) => this.outlets.of(d) !== "hide").length ?? story.outlets;
      const newest = articles.length === story.articles.length ? story.newest : Math.max(...articles.map((a) => a.seenAt ?? 0));
      return [{ ...story, articles, outlets, newest }];
    });
    return { ...topic, stories };
  }

  find(query: SearchQuery): Saved | undefined {
    const key = queryKey(query);
    return this.list.find((s) => queryKey(s.query) === key);
  }

  /** Save a search, or forget it. Returns false if there is no room. */
  toggle(query: SearchQuery, seen: number): boolean {
    const known = this.find(query);
    if (!known && this.list.length >= MAX_SAVED) return false;
    this.list = known ? this.list.filter((s) => s !== known) : [{ query, seen, fresh: 0, threshold: query.range ? 0 : 1, topic: null }, ...this.list];
    this.write();
    return true;
  }

  setThreshold(saved: Saved, threshold: number): void {
    if (!this.list.includes(saved) || !validThreshold(threshold)) return;
    saved.threshold = threshold;
    this.write();
  }

  /** Note what has been shown, so that only newer articles count as new. */
  markSeen(query: SearchQuery, seen: number): void {
    const known = this.find(query);
    if (!known || (known.seen >= seen && known.fresh === 0)) return;
    known.seen = Math.max(known.seen, seen);
    known.fresh = 0;
    this.write();
  }

  async count(skip = 0): Promise<void> {
    let changed = false;
    const searches = this.list.slice(skip).filter((item) => !item.query.range);
    for (const asked of batches(searches)) {
      const seen = asked.map((s) => s.seen);
      const response = await fetch(`/api/counts?${this.request(asked)}`, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
      const data = response?.ok ? await response.json().catch(() => null) as CountsResponse | null : null;
      asked.forEach((saved, i) => {
        const fresh = this.visibleCount(data?.counts?.[i], data?.byPublisher?.[i]);
        if (saved.seen !== seen[i] || fresh === saved.fresh) return;
        saved.fresh = fresh;
        changed = true;
      });
    }
    if (changed) this.onChange();
  }

  /** The searches whose stories the home page shows. */
  onHome(): readonly Saved[] {
    return this.list.slice(0, ON_HOME);
  }

  async loadTopics(): Promise<void> {
    if (this.list.length > ON_HOME) void this.count(ON_HOME);
    const searches = this.onHome();
    for (const asked of batches(searches)) {
      const seen = asked.map((s) => s.seen);
      const answer = await fetchTopics(this.request(asked), AbortSignal.timeout(20_000)).catch(() => null);
      asked.forEach((saved, i) => {
        if (saved.seen !== seen[i]) return;
        const topic = answer?.topics[i];
        if (answer) saved.topic = topic ? this.visibleTopic(topic) : null;
        saved.fresh = saved.query.range ? 0 : this.visibleCount(topic?.fresh, answer?.byPublisher?.[i]);
      });
    }
    if (searches.length) this.onChange();
  }

  private write(): void {
    storage.set(KEY, JSON.stringify(this.list.map(({ query, seen, threshold }) => [String(paramsFromQuery(query)), seen, threshold])));
    this.onChange();
  }
}

/** Non-Latin search terms grow substantially when the nested search is
 * URL-encoded. Keep even a full watchlist below common HTTP line limits. */
function* batches(searches: readonly Saved[]): Generator<Saved[]> {
  let group: Saved[] = [];
  let length = 0;
  for (const item of searches) {
    const size = toParams([item]).toString().length;
    if (group.length && length + size > 7400) {
      yield group;
      group = [];
      length = 0;
    }
    group.push(item);
    length += size;
  }
  if (group.length) yield group;
}

function toParams(searches: readonly Saved[]): URLSearchParams {
  const params = new URLSearchParams({ includeSample: "1" });
  for (const { query, seen } of searches) {
    const search = paramsFromQuery(query);
    search.set("since", String(seen));
    params.append("s", String(search));
  }
  return params;
}

function validThreshold(value: unknown): value is number {
  return typeof value === "number" && [0, 1, 3, 5, 10, 25, 50].includes(value);
}

/** Read what is stored, dropping anything unusable. */
function read(): Saved[] {
  let stored: unknown;
  try {
    stored = JSON.parse(storage.get(KEY) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(stored)) return [];
  return stored.slice(0, MAX_SAVED).flatMap((entry: unknown): Saved[] => {
    const [address, seen, threshold] = Array.isArray(entry) ? (entry as unknown[]) : [];
    if (typeof address !== "string" || typeof seen !== "number") return [];
    const params = new URLSearchParams(address);
    const q = params.get("q") ?? "";
    const timespan = params.get("timespan");
    if (keywordProblem(q) || !isTimespan(timespan) || typeof searchFilters(params) === "string") return [];
    return [{ query: queryFromParams(params), seen, fresh: null, threshold: validThreshold(threshold) ? threshold : 0, topic: null }];
  });
}

const STORIES_KEY = "stories";
export const MAX_STORIES = 20;
/** Reports kept of each, so that the browser's storage does not fill up. */
const MAX_REPORTS = 200;

const isArticle = (a: unknown): a is Article => {
  if (typeof a !== "object" || a === null) return false;
  const { url, title, domain, seenAt, country, language, image } = a as Record<string, unknown>;
  return (
    [title, domain, country, language].every((v) => typeof v === "string") &&
    typeof url === "string" && /^https?:/.test(url) &&
    (seenAt === null || typeof seenAt === "number") && (image === null || typeof image === "string")
  );
};

/** Stories kept in this browser, so that they last after they leave the home page. */
export function readStories(): Story[] {
  let stored: unknown;
  try {
    stored = JSON.parse(storage.get(STORIES_KEY) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(stored)) return [];
  return stored.slice(0, MAX_STORIES).flatMap((entry: unknown) => {
    const articles = Array.isArray(entry) ? entry.filter(isArticle).map((a) => ({ ...a, summary: typeof a.summary === "string" ? a.summary : "", relevance: 0 })) : [];
    return articles.length > 0 ? [toStory(articles)] : [];
  });
}

export function writeStories(stories: Story[]): void {
  // Keep the first report, which marks where the story began.
  const short = ({ articles }: Story): Article[] => (articles.length <= MAX_REPORTS ? articles : [...articles.slice(0, MAX_REPORTS - 1), ...articles.slice(-1)]);
  storage.set(STORIES_KEY, JSON.stringify(stories.map(short)));
}

/** Hiding a publisher changes the view, never the stored copy. */
export function visibleSaved(stories: Story[], outlets: Outlets): Story[] {
  return stories.flatMap((story) => {
    const articles = story.articles.filter((a) => outlets.of(a.domain) !== "hide");
    return articles.length ? [toStory(articles, (a) => outlets.of(a.domain) === "prefer")] : [];
  });
}
