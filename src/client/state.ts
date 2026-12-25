import type { SearchQuery } from "../shared/query.ts";
import { reach, type Story } from "../shared/stories.ts";
import { HOUR, TIMESPANS } from "../shared/time.ts";
import type { Article, NewsResponse } from "../shared/types.ts";
import type { Failure } from "./api.ts";

export type View = "home" | "search";
/** The order of the stories. Rising and saved also leave stories out. */
export type Rank = "covered" | "rising" | "newest" | "relevance" | "saved";
export type PanelTab = "stories" | "reports" | "headlines" | "countries";
export interface Period {
  from: number;
  to: number;
}

export interface State {
  /** The most covered stories, or the results of a search. */
  view: View;
  /** What was searched. query.country is set only for a country-only search. */
  query: SearchQuery;
  data: NewsResponse | null;
  /** Everything loaded, grouped. Filters are applied to this. */
  stories: Story[];
  /** Stories kept in this browser, as they were when last seen. */
  kept: Story[];
  /** How far back the home page goes. */
  hours: number;
  loading: boolean;
  /** True while GDELT's full-text results are awaited behind the quick ones. */
  adding: boolean;
  failure: Failure | null;
  /** True while the page is waiting to retry by itself. */
  retrying: boolean;
  /** Filters applied in the browser to what has been loaded. */
  country: string | null;
  language: string | null;
  /** The moment being looked at. Only earlier reports are shown. Null for the latest. */
  at: number | null;
  /** Time is running: through one story, or through everything. */
  playing: "story" | "all" | null;
  /** The chosen story. Null shows the leading story at home, and all results of a search. */
  focus: string | null;
  rank: Rank;
  panel: PanelTab | null;
  /** Headlines in English, by article address. */
  translations: Map<string, string>;
  translating: boolean;
  /** Show the English headlines, where there are any. */
  english: boolean;
  /** Articles whose original headline was asked for. */
  originals: Set<string>;
}

/** A story as it stood at the moment being looked at, under the filters. */
export interface Standing {
  story: Story;
  /** Its reports so far, newest first. */
  seen: Article[];
  outlets: number;
  countries: number;
  /** Outlets that joined lately. */
  rising: number;
  reach: number;
}

export interface Moment {
  now: number;
  period: Period;
  ranked: Standing[];
  /** The story to show. Null when a search shows all its results, or nothing was found. */
  focus: Standing | null;
}

/** The share of the period that counts as lately: 2 hours of the home page's 12. */
const LATELY = 1 / 6;

export function period(state: State): Period {
  const to = state.data?.fetchedAt ?? Date.now();
  if (state.rank === "saved" && state.kept.length > 0) {
    // A saved story can be older than anything else on the page.
    const times = state.kept.flatMap((s) => s.articles.flatMap((a) => a.seenAt ?? []));
    return { from: Math.min(to - HOUR, ...times), to };
  }
  return { from: to - (state.view === "home" ? state.hours * HOUR : TIMESPANS[state.query.timespan].ms), to };
}

type Filter = "country" | "language" | "time";

export function passes(state: State, ...ignore: Filter[]): (article: Article) => boolean {
  const country = ignore.includes("country") ? null : state.country;
  const language = ignore.includes("language") ? null : state.language;
  const at = ignore.includes("time") ? null : state.at;
  return (a) =>
    (country === null || a.country === country) &&
    (language === null || a.language === language) &&
    (at === null || (a.seenAt !== null && a.seenAt <= at));
}

/** Saved stories, with the reports loaded since. */
function keptStories({ kept, stories }: State): Story[] {
  return kept.map((story) => sameStory(stories, story) ?? story);
}

/** The same story in another list. Its key changes if an earlier report turns up. */
export function sameStory(stories: Story[], story: Story): Story | undefined {
  const urls = new Set(story.articles.map((a) => a.url));
  return stories.find((s) => s.key === story.key) ?? stories.find((s) => s.articles.some((a) => urls.has(a.url)));
}

/** The stories to choose from, before any filter. */
export const candidates = (state: State): Story[] => (state.rank === "saved" ? keptStories(state) : state.stories);

function stand(story: Story, pass: (a: Article) => boolean, lately: number): Standing {
  const seen = story.articles.filter(pass);
  const countries = new Set(seen.map((a) => a.country).filter(Boolean)).size;
  const recent = seen.filter((a) => (a.seenAt ?? 0) > lately);
  return { story, seen, outlets: outlets(seen), countries, rising: outlets(recent), reach: reach(seen, countries) };
}

export const outlets = (articles: Article[]): number => new Set(articles.map((a) => a.domain)).size;

export function look(state: State, clock = Date.now()): Moment {
  const span = period(state);
  const now = state.at ?? clock;
  const lately = (state.at ?? span.to) - (span.to - span.from) * LATELY;
  const pass = passes(state);
  const all = candidates(state);
  const standing = all.map((story) => stand(story, pass, lately));
  const ranked = order(standing.filter((s) => s.seen.length > 0 && (state.rank !== "rising" || s.rising > 0)), state);

  let focus = ranked.find((s) => s.story.key === state.focus) ?? null;
  // While moving through time, stay with the chosen story even where it has no reports.
  if (!focus && state.focus && (state.playing === "story" || state.at !== null)) {
    focus = standing.find((s) => s.story.key === state.focus) ?? null;
  }
  if (!focus && (state.view === "home" || state.rank === "saved")) focus = ranked[0] ?? null;
  return { now, period: span, ranked, focus };
}

function order(stories: Standing[], { rank, view }: State): Standing[] {
  const newest = (s: Standing): number => s.seen[0]?.seenAt ?? 0;
  const match = (s: Standing): number => Math.max(...s.seen.map((a) => a.relevance));
  // One site can fill a search with near copies, so outlets count there; at home each outlet is already counted once.
  const wide = (s: Standing): number => (view === "home" ? s.reach : s.outlets);
  const scores: Record<Rank, (s: Standing) => number> = { covered: wide, rising: (s) => s.rising, newest, relevance: match, saved: newest };
  return stories
    .map((s) => ({ s, score: scores[rank](s), newest: newest(s) }))
    .sort((a, b) => b.score - a.score || b.newest - a.newest)
    .map(({ s }) => s);
}

/** Count articles by a field, largest first. */
export function countBy(articles: Article[], field: "country" | "language"): [string, number][] {
  const counts = new Map<string, number>();
  for (const article of articles) {
    if (article[field]) counts.set(article[field], (counts.get(article[field]) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** The headline to show, and whether it is a translation. */
export function headline(state: State, article: Article): { title: string; translated: boolean } {
  const english = state.english ? state.translations.get(article.url) : undefined;
  return english === undefined || state.originals.has(article.url)
    ? { title: article.title, translated: false }
    : { title: english, translated: true };
}

export const isForeign = (a: Article): boolean => a.language !== "" && a.language !== "English";
