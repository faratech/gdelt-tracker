import { findCountry, type Country } from "./countries.ts";
import { DEFAULT_TIMESPAN, isTimespan, type Timespan } from "./time.ts";

export const DEFAULT_KEYWORD = "earthquake";
export const MAX_KEYWORD_LENGTH = 200;
/** The most articles GDELT returns for one search. */
export const MAX_RECORDS = 250;

export interface SearchQuery {
  q: string;
  timespan: Timespan;
  country: Country | null;
}

/** Explain what is wrong with a search term, or return null if it is usable. */
export function keywordProblem(raw: string): string | null {
  const q = raw.trim();
  if (q === "") return "Enter something to search for.";
  if ([...q].length > MAX_KEYWORD_LENGTH) {
    return `Shorten the search to ${MAX_KEYWORD_LENGTH} characters or fewer.`;
  }
  if (/[\u0000-\u001f\u007f]/.test(q)) return "Remove the control characters from the search.";
  if (!/[\p{L}\p{N}]/u.test(q)) return "Use at least one letter or number.";
  if ((q.match(/"/g)?.length ?? 0) % 2 === 1) return "Close the quotation marks in the search.";
  return null;
}

/**
 * Turn what someone typed into GDELT's query syntax. Plain text is searched as
 * an exact phrase. Text that already uses quotes or brackets is passed through,
 * so GDELT operators such as ("wild fire" OR bushfire) work.
 */
export function buildGdeltQuery(query: SearchQuery): string {
  const q = query.q.trim();
  const keyword = /["()]/.test(q) ? q : `"${q.replace(/\s+/g, " ")}"`;
  return query.country ? `${keyword} sourcecountry:${query.country.code}` : keyword;
}

/** One key per distinct search, so equivalent searches share a cache entry. */
export function queryKey(query: SearchQuery): string {
  const q = query.q.trim().replace(/\s+/g, " ");
  // Operators such as OR are case-sensitive; plain phrases are not.
  const normal = /["()]/.test(q) ? q : q.toLowerCase();
  return JSON.stringify([normal, query.timespan, query.country?.code ?? ""]);
}

/** Read a page URL. Anything unusable falls back to its default. */
export function queryFromParams(params: URLSearchParams): SearchQuery {
  const q = params.get("q")?.trim() ?? "";
  const timespan = params.get("timespan");
  return {
    q: keywordProblem(q) === null ? q : DEFAULT_KEYWORD,
    timespan: isTimespan(timespan) ? timespan : DEFAULT_TIMESPAN,
    country: findCountry(params.get("country")) ?? null,
  };
}

export function paramsFromQuery(query: SearchQuery): URLSearchParams {
  const params = new URLSearchParams({ q: query.q, timespan: query.timespan });
  if (query.country) params.set("country", query.country.name);
  return params;
}
