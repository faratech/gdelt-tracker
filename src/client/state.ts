import type { SearchQuery } from "../shared/query.ts";
import { toStory, type Story } from "../shared/stories.ts";
import { TIMESPANS } from "../shared/time.ts";
import type { Article, NewsResponse } from "../shared/types.ts";
import type { Failure } from "./api.ts";

export type View = "home" | "search";
export type Sort = "newest" | "covered" | "relevance" | "country";
export type MapMode = "circles" | "groups" | "heat";
export interface TimeRange {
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
  range: TimeRange | null;
  /** The story that is open. The map and charts show only its reports. */
  open: string | null;
  /** Null until chosen: the best order depends on the view. */
  sort: Sort | null;
  /** Headlines in English, by article address. */
  translations: Map<string, string>;
  translating: boolean;
  /** Show the English headlines, where there are any. */
  english: boolean;
  mode: MapMode;
}

type Filter = "country" | "language" | "range";

export const sortOf = (state: State): Sort => state.sort ?? (state.view === "home" ? "covered" : "newest");

/** The period on screen, for the chart and for the marks under headlines. */
export function period(state: State): TimeRange {
  const to = state.data?.fetchedAt ?? Date.now();
  const ms = state.view === "home" ? state.hours * 3_600_000 : TIMESPANS[state.query.timespan].ms;
  return { from: to - ms, to };
}

function passes(state: State, ignore: Filter[]): (article: Article) => boolean {
  const { country, language, range } = state;
  const use = (name: Filter): boolean => !ignore.includes(name);
  return (a) =>
    (!use("country") || country === null || a.country === country) &&
    (!use("language") || language === null || a.language === language) &&
    (!use("range") || range === null || (a.seenAt !== null && a.seenAt >= range.from && a.seenAt < range.to));
}

/** Articles that pass every filter except the ones named, from the open story if there is one. */
export function filtered(state: State, ...ignore: Filter[]): Article[] {
  const pass = passes(state, ignore);
  const open = state.stories.find((s) => s.key === state.open);
  return (open?.articles ?? state.stories.flatMap((s) => s.articles)).filter(pass);
}

/** Stories with at least one article that passes the filters, in the chosen order. */
export function visibleStories(state: State): Story[] {
  const pass = passes(state, []);
  const all = !state.country && !state.language && !state.range;
  const stories = all
    ? state.stories
    : state.stories.flatMap((story) => {
        const articles = story.articles.filter(pass);
        if (articles.length === story.articles.length) return [story];
        return articles.length > 0 ? [toStory(articles, story.key)] : [];
      });
  // The server already puts the most covered first, allowing for chains that print one text many times.
  if (state.view === "home" && sortOf(state) === "covered") return stories;
  return order(stories, sortOf(state));
}

export function order(stories: Story[], sort: Sort): Story[] {
  const newest = (s: Story): number => s.articles[0]?.seenAt ?? 0;
  const match = (s: Story): number => Math.max(...s.articles.map((a) => a.relevance));
  return stories
    .map((story) => ({ story, newest: newest(story), match: sort === "relevance" ? match(story) : 0 }))
    .sort((x, y) => {
      const [a, b] = [x.story, y.story];
      if (sort === "relevance" && x.match !== y.match) return y.match - x.match;
      if (sort === "covered" && a.outlets !== b.outlets) return b.outlets - a.outlets;
      if (sort === "country" && a.lead.country !== b.lead.country) {
        // Stories without a country go last.
        if (!a.lead.country !== !b.lead.country) return a.lead.country ? -1 : 1;
        return a.lead.country.localeCompare(b.lead.country);
      }
      return y.newest - x.newest;
    })
    .map(({ story }) => story);
}

/** Count articles by a field, largest first. */
export function countBy(articles: Article[], field: "country" | "language"): [string, number][] {
  const counts = new Map<string, number>();
  for (const article of articles) {
    if (article[field]) counts.set(article[field], (counts.get(article[field]) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
