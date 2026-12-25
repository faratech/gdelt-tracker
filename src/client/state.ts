import type { SearchQuery } from "../shared/query.ts";
import type { Article, NewsResponse } from "../shared/types.ts";
import type { Failure } from "./api.ts";

export type Sort = "newest" | "relevance" | "country";
export type MapMode = "circles" | "groups" | "heat";
export interface TimeRange {
  from: number;
  to: number;
}

export interface State {
  /** What was searched. query.country is set only for a country-only search. */
  query: SearchQuery;
  data: NewsResponse | null;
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
  sort: Sort;
  /** Headlines in English, by article address. */
  translations: Map<string, string>;
  translating: boolean;
  /** Show the English headlines, where there are any. */
  english: boolean;
  mode: MapMode;
}

type Filter = "country" | "language" | "range";

/** Articles that pass every filter except the ones named. */
export function filtered(state: State, ...ignore: Filter[]): Article[] {
  const { country, language, range } = state;
  const use = (name: Filter): boolean => !ignore.includes(name);
  return (state.data?.articles ?? []).filter(
    (a) =>
      (!use("country") || country === null || a.country === country) &&
      (!use("language") || language === null || a.language === language) &&
      (!use("range") ||
        range === null ||
        (a.seenAt !== null && a.seenAt >= range.from && a.seenAt < range.to)),
  );
}

export function sorted(articles: Article[], sort: Sort): Article[] {
  const newest = (a: Article, b: Article): number => (b.seenAt ?? 0) - (a.seenAt ?? 0);
  return articles.toSorted((a, b) => {
    if (sort === "relevance") return b.relevance - a.relevance || newest(a, b);
    if (sort === "country") {
      // Articles without a country go last.
      if (!a.country !== !b.country) return a.country ? -1 : 1;
      return a.country.localeCompare(b.country) || newest(a, b);
    }
    return newest(a, b);
  });
}

/** Count articles by a field, largest first. */
export function countBy(articles: Article[], field: "country" | "language"): [string, number][] {
  const counts = new Map<string, number>();
  for (const article of articles) {
    if (article[field]) counts.set(article[field], (counts.get(article[field]) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
