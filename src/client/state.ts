import { idOf } from "../shared/links.ts";
import { bounds } from "../shared/search.ts";
import { findCountry } from "../shared/countries.ts";
import type { SearchQuery } from "../shared/query.ts";
import type { Section } from "../shared/sections.ts";
import { reach, type Story } from "../shared/stories.ts";
import { DAY, HOUR, TIMESPANS } from "../shared/time.ts";
import type { Article, NewsResponse, TopResponse } from "../shared/types.ts";
import type { EditionUpdate } from "./live.ts";
import type { Failure } from "./api.ts";
import type { ReadStories } from "./prefs.ts";

export type View = "home" | "search";
/** The parts of the home page. */
export type Tab = "top" | Section | "saved";
/** The order of the stories. Rising also leaves stories out. */
export type Rank = "top" | "covered" | "rising" | "newest" | "relevance";
export interface Period {
  from: number;
  to: number;
}

export interface State {
  /** The ranked edition, or the results of a search. */
  view: View;
  tab: Tab;
  /** What was searched. query.country is set only for a country-only search. */
  query: SearchQuery;
  invalidFilters: string | null;
  data: NewsResponse | null;
  /** Everything loaded, grouped. Filters are applied to this. */
  stories: Story[];
  /** The story whose page is open. It can be older than the list, and has every report since it began. */
  page: Story | null;
  /** That page is being fetched. */
  paging: boolean;
  /** Stories kept in this browser, as they were when last seen. */
  kept: Story[];
  /** Includes stories whose publishers are all hidden in this browser. */
  savedCount: number;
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
  /** An optional selection within the full timeline. */
  window: Period | null;
  /** Time is running: through one story, or through everything. */
  playing: "story" | "all" | null;
  /** The story on the globe. Null shows them all together. */
  focus: string | null;
  /** That story is open for reading, in place of the list. */
  reading: boolean;
  /** The story in the address, which is opened once it has been loaded. */
  wanted: string | null;
  /** The story pointed at in the list, which the globe shows meanwhile. */
  hover: string | null;
  /** The globe fills the page. */
  globe: boolean;
  rank: Rank;
  read: ReadStories;
  /** Leave stories that were read out of the list, until they gain reports. */
  hideRead: boolean;
  /** Show photos, maps and drawings. */
  pictures: boolean;
  /** Headlines in English, by article address. */
  translations: Map<string, string>;
  translating: boolean;
  groupLanguages: boolean;
  /** The server has a configured summary provider. */
  aiAvailable: boolean;
  aiRouter: boolean;
  aiLocal: boolean;
  newsDesk: boolean;
  updates?: EditionUpdate[];
  storyIds?: TopResponse["storyIds"];
  pageId?: string | null;
  /** Public article leads, kept separate from saved stories and publisher text. */
  previews?: TopResponse["previews"];
  highlights?: TopResponse["highlights"];
  /** Show the English headlines, where there are any. */
  english: boolean;
  /** Summaries in English, by article address. They are fetched for the story being read. */
  summaries: Map<string, string>;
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
  /** Reports since it was read. Null if it was not. */
  gained: number | null;
}

/** Keep the original key for navigation while deriving the headline, artwork
 * and excerpts from the same reports as the counts and exports. */
export function visibleStory({ story, seen, outlets, countries }: Standing): Story {
  if (!seen.length || seen.length === story.articles.length) return story;
  return { key: story.key, articles: seen, outlets, countries, lead: seen.includes(story.lead) ? story.lead : seen[0]! };
}

export interface Moment {
  now: number;
  period: Period;
  ranked: Standing[];
  /** Those of them to list. */
  listed: Standing[];
  /** The story that was chosen, if any. */
  focus: Standing | null;
  /** The story on the globe: the one pointed at, or else the chosen one. */
  shown: Standing | null;
}

/** The share of the period that counts as lately: 2 hours of the home page's 12. */
const LATELY = 1 / 6;

export const period = (state: State): Period => state.window ?? fullPeriod(state);

export function fullPeriod(state: State): Period {
  if (state.view === "search" && state.query.range) {
    const range = bounds(state.query.range);
    return { from: range.from, to: Math.max(range.from + 1, Math.min(Date.now(), range.to)) };
  }
  const to = state.data?.fetchedAt ?? Date.now();
  if (state.page && state.view === "home" && !isSaved(state)) {
    // Its own time, which may be long ago.
    const times = state.page.articles.flatMap((a) => a.seenAt ?? []);
    const end = times.length && Math.max(...times) < to - DAY ? Math.max(...times) + HOUR : to;
    return { from: Math.min(end - state.hours * HOUR, ...times), to: end };
  }
  if (isSaved(state) && state.kept.length > 0) {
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
    (!state.window || (a.seenAt !== null && a.seenAt >= state.window.from && a.seenAt <= state.window.to)) &&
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

export const isSaved = (state: State): boolean => state.view === "home" && state.tab === "saved";

/** The changing list key identifies a set of reports. Its permanent
 * address is stable across splits, additions and expired sources. */
export function coverageId(state: State, key: string): string {
  const name = idOf(key);
  if (state.view !== "home" || isSaved(state)) return name;
  if (state.page?.key === key && state.pageId) return state.pageId;
  return state.storyIds?.[name] ?? state.previews?.[name]?.id ?? name;
}

export const showPreviews = (state: State): boolean => state.newsDesk && state.view === "home" &&
  !isSaved(state) && !state.country && !state.language && !state.window && state.at === null;

/** The stories to choose from, before any filter. */
export const candidates = (state: State): Story[] => (isSaved(state) ? keptStories(state) : state.page ? withPage(state.stories, state.page) : state.stories);

function withPage(stories: Story[], page: Story): Story[] {
  const listed = sameStory(stories, page);
  return listed ? stories.map((s) => (s === listed ? page : s)) : [...stories, page];
}

function stand(story: Story, pass: (a: Article) => boolean, lately: number, read: ReadStories): Standing {
  const seen = story.articles.filter(pass);
  const countries = new Set(seen.map((a) => a.country).filter(Boolean)).size;
  const recent = seen.filter((a) => (a.seenAt ?? 0) > lately);
  return { story, seen, outlets: outlets(seen), countries, rising: outlets(recent), reach: reach(seen, countries), gained: read.gained(story.articles) };
}

export const outlets = (articles: Article[]): number => new Set(articles.map((a) => a.domain)).size;

export function look(state: State, clock = Date.now()): Moment {
  const span = period(state);
  const now = state.at ?? clock;
  const lately = (state.at ?? span.to) - (span.to - span.from) * LATELY;
  const pass = passes(state);
  const all = candidates(state);
  const standing = all.map((story) => stand(story, pass, lately, state.read));
  const ranked = order(standing.filter((s) => s.seen.length > 0 && (state.rank !== "rising" || s.rising > 0)), state);

  // A chosen story stays even where the filters leave it no reports.
  const find = (key: string | null): Standing | null => (key === null ? null : (standing.find((s) => s.story.key === key) ?? null));
  const focus = find(state.focus);
  const listed = state.hideRead ? ranked.filter((s) => s.gained !== 0) : ranked;
  return { now, period: span, ranked, listed, focus, shown: find(state.hover) ?? focus };
}

function order(stories: Standing[], { rank, view, at, window }: State): Standing[] {
  // The server chose the leads using the whole edition. Historical
  // playback must only rank by reports visible at the selected time.
  if (rank === "top" && at === null && !window) return stories;
  const newest = (s: Standing): number => s.seen[0]?.seenAt ?? 0;
  const match = (s: Standing): number => Math.max(...s.seen.map((a) => a.relevance));
  // Distinct outlets and different headlines both matter. An identical wire
  // headline repeated by four sites should not beat three separate accounts.
  const wide = (s: Standing): number => view === "home" ? s.reach
    : s.outlets * Math.min(s.outlets, new Set(s.seen.map((a) => a.title.toLowerCase())).size);
  const scores: Record<Rank, (s: Standing) => number> = { top: wide, covered: wide, rising: (s) => s.rising, newest, relevance: match };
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

/** A summary to show, in English where there is a translation. */
export const summaryOf = (state: State, article: Article): string =>
  (state.english && !state.originals.has(article.url) ? state.summaries.get(article.url) : undefined) ?? article.summary;

/** Every report of a story up to now, whatever the country filter. */
export function everywhere(focus: Standing, state: State): Article[] {
  return focus.story.articles.filter(passes(state, "country"));
}

export const byTime = (ranked: Standing[]): Article[] => ranked.flatMap((s) => s.seen).sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));

/** "162 outlets", "in 3 countries" */
export function extent(articles: Article[]): { outlets: number; where: string } {
  const countries = countBy(articles, "country");
  const where = countries.length === 0 ? "" : countries.length === 1 ? `in ${countries[0]?.[0]}` : `in ${countries.length} countries`;
  return { outlets: outlets(articles), where };
}

/** The search with the country that was picked, as someone would save it. */
export const asked = ({ query, country }: State): SearchQuery => ({ ...query, country: findCountry(country) ?? null });
