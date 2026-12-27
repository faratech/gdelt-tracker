import { findCountry } from "../shared/countries.ts";
import { storyIn, storyPath } from "../shared/links.ts";
import { paramsFromQuery, queryFromParams, type SearchQuery } from "../shared/query.ts";
import { archiveOnly, searchFilters } from "../shared/search.ts";
import { isSection } from "../shared/sections.ts";
import type { State, Tab, View } from "./state.ts";

export interface Place {
  view: View;
  tab: Tab;
  query: SearchQuery;
  /** Never replace a malformed archive link with an unrelated live search. */
  invalidFilters: string | null;
  /** A filter on what is loaded, not part of the search. */
  country: string | null;
  /** The story being read. */
  story: string | null;
}

/** @param from The part of the home page that a story was opened from, which its own address does not say. */
export function readAddress({ pathname, search }: Pick<Location, "pathname" | "search">, from?: Tab): Place {
  const params = new URLSearchParams(search);
  const own = storyIn(pathname);
  const query = queryFromParams(params);
  const section = params.get("section");
  const searchView = !own && !!params.get("q")?.trim();
  const filters = searchView ? searchFilters(params) : null;
  return {
    view: searchView ? "search" : "home",
    invalidFilters: typeof filters === "string" ? filters : null,
    tab: section === "saved" || isSection(section) ? section : own ? (from ?? "top") : "top",
    query: archiveOnly(query) ? query : { ...query, country: null },
    country: query.country?.name ?? null,
    story: own ?? params.get("story"),
  };
}

/** Whether a story has a page of its own. Results of a search and saved stories may not. */
export const hasPage = ({ view, tab }: Pick<State, "view" | "tab">): boolean => view === "home" && tab !== "saved";

/** The address of what is on show, with some of it changed. */
export function addressOf(state: Pick<State, "view" | "tab" | "query" | "country">, changes: Partial<Place> & { /** The headline of the story. */ title?: string } = {}): string {
  const { view, tab, query, country, story, title } = { ...state, story: null, title: "", ...changes };
  const place = findCountry(country);
  let params = new URLSearchParams();
  if (view === "search") params = paramsFromQuery({ ...query, country: place ?? null });
  else {
    if (story && hasPage({ view, tab })) return storyPath(story, title) + (place ? `?${new URLSearchParams({ country: place.name })}` : "");
    if (tab !== "top") params.set("section", tab);
    if (place) params.set("country", place.name);
  }
  if (story) params.set("story", story);
  const search = params.toString();
  return search ? `/?${search}` : "/";
}

/** Only include tracker parameters in shared links and portable research reports. */
export function shareAddress({ origin, pathname, search }: Pick<Location, "origin" | "pathname" | "search">): string {
  const url = new URL(origin);
  url.pathname = pathname;
  const params = new URLSearchParams(search);
  for (const key of ["q", "timespan", "from", "to", "country", "language", "domain", "section", "story"]) {
    const value = params.get(key);
    if (value !== null) url.searchParams.set(key, value);
  }
  return url.href;
}
