import { findCountry } from "../shared/countries.ts";
import { keywordProblem, paramsFromQuery, queryKey, type SearchQuery } from "../shared/query.ts";
import { isTimespan } from "../shared/time.ts";
import { toStory, type Story } from "../shared/stories.ts";
import type { Article, CountsResponse, Topic } from "../shared/types.ts";
import { fetchTopics } from "./api.ts";
import { storage } from "./dom.ts";

export interface Saved {
  query: SearchQuery;
  /** The newest article shown when this search was last looked at. */
  seen: number;
  /** Articles since then. Null if not known. */
  fresh: number | null;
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
  onChange: () => void = () => undefined;

  constructor() {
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

  find(query: SearchQuery): Saved | undefined {
    const key = queryKey(query);
    return this.list.find((s) => queryKey(s.query) === key);
  }

  /** Save a search, or forget it. Returns false if there is no room. */
  toggle(query: SearchQuery, seen: number): boolean {
    const known = this.find(query);
    if (!known && this.list.length >= MAX_SAVED) return false;
    this.list = known ? this.list.filter((s) => s !== known) : [{ query, seen, fresh: 0, topic: null }, ...this.list];
    this.write();
    return true;
  }

  /** Note what has been shown, so that only newer articles count as new. */
  markSeen(query: SearchQuery, seen: number): void {
    const known = this.find(query);
    if (!known || (known.seen >= seen && known.fresh === 0)) return;
    known.seen = Math.max(known.seen, seen);
    known.fresh = 0;
    this.write();
  }

  async count(): Promise<void> {
    if (this.list.length === 0) return;
    const asked = [...this.list];
    const response = await fetch(`/api/counts?${toParams(asked)}`).catch(() => null);
    if (!response?.ok) return;
    const { counts } = (await response.json()) as CountsResponse;
    asked.forEach((saved, i) => (saved.fresh = counts[i] ?? null));
    this.onChange();
  }

  /** The searches whose stories the home page shows. */
  onHome(): readonly Saved[] {
    return this.list.slice(0, ON_HOME);
  }

  async loadTopics(): Promise<void> {
    const asked = [...this.onHome()];
    if (asked.length === 0) return;
    const answer = await fetchTopics(toParams(asked), new AbortController().signal).catch(() => null);
    if (!answer) return;
    asked.forEach((saved, i) => {
      saved.topic = answer.topics[i] ?? null;
      saved.fresh = saved.topic?.fresh ?? saved.fresh;
    });
    this.onChange();
  }

  private write(): void {
    storage.set(KEY, JSON.stringify(this.list.map(({ query, seen }) => [String(paramsFromQuery(query)), seen])));
    this.onChange();
  }
}

function toParams(searches: readonly Saved[]): URLSearchParams {
  const params = new URLSearchParams();
  for (const { query, seen } of searches) {
    const search = paramsFromQuery(query);
    search.set("since", String(seen));
    params.append("s", String(search));
  }
  return params;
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
    const [address, seen] = Array.isArray(entry) ? (entry as unknown[]) : [];
    if (typeof address !== "string" || typeof seen !== "number") return [];
    const params = new URLSearchParams(address);
    const q = params.get("q") ?? "";
    const timespan = params.get("timespan");
    if (keywordProblem(q) || !isTimespan(timespan)) return [];
    return [{ query: { q, timespan, country: findCountry(params.get("country")) ?? null }, seen, fresh: null, topic: null }];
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
