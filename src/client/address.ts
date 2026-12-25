import { findCountry } from "../shared/countries.ts";
import { paramsFromQuery, queryFromParams, type SearchQuery } from "../shared/query.ts";
import { isSection } from "../shared/sections.ts";
import type { State, Tab, View } from "./state.ts";

export interface Place {
  view: View;
  tab: Tab;
  query: SearchQuery;
  /** A filter on what is loaded, not part of the search. */
  country: string | null;
  /** The story being read. */
  story: string | null;
}

export function readAddress(search: string): Place {
  const params = new URLSearchParams(search);
  const query = queryFromParams(params);
  const section = params.get("section");
  return {
    view: params.get("q")?.trim() ? "search" : "home",
    tab: section === "saved" || isSection(section) ? section : "top",
    query: { ...query, country: null },
    country: query.country?.name ?? null,
    story: params.get("story"),
  };
}

/** The address of what is on show, with some of it changed. */
export function addressOf(state: Pick<State, "view" | "tab" | "query" | "country">, changes: Partial<Place> = {}): string {
  const { view, tab, query, country, story } = { ...state, story: null, ...changes };
  const place = findCountry(country);
  let params = new URLSearchParams();
  if (view === "search") params = paramsFromQuery({ ...query, country: place ?? null });
  else {
    if (tab !== "top") params.set("section", tab);
    if (place) params.set("country", place.name);
  }
  if (story) params.set("story", story);
  return params.size > 0 ? `/?${params}` : "/";
}
