import { searchFilters, type SearchFilters } from "./search.ts";
import { findCountry, type Country } from "./countries.ts";
import { DEFAULT_TIMESPAN, isTimespan, type Timespan } from "./time.ts";

export const DEFAULT_KEYWORD = "earthquake";
export const MAX_KEYWORD_LENGTH = 200;
/** The most articles GDELT returns for one search. */
export const MAX_RECORDS = 250;

export interface SearchQuery extends SearchFilters {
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

/** GDELT's own operators, such as theme: or tone>5. */
export const OPERATOR = /^-?[a-z]+\d*[:<>=]/i;
/** Quotes and brackets are for people who want to say exactly what to match. */
const EXACT = /["()]/;
/** GDELT refuses short words in quotes, so only those with other signs in them, such as "covid-19", get any. */
const WORD = /^-?[\p{L}\p{M}\p{N}]+$/u;
const SMALL = new Set("a an and are at by for from in is of on or the to with".split(" "));

/** The words of a plain search that have to match. Small ones are left out, unless there is nothing else. */
export function plainWords(q: string): string[] {
  const words = q.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w) && w !== "AND");
  const large = words.filter((w) => w === "OR" || !SMALL.has(w.toLowerCase()));
  return large.some((w) => w !== "OR") ? large : words;
}

export const isPlain = (q: string): boolean => !EXACT.test(q);

/** The words and phrases a search looks for, to mark them in what is found. */
export function sought(q: string): string[] {
  if (isPlain(q)) return plainWords(q).filter((w) => w !== "OR" && !w.startsWith("-") && !OPERATOR.test(w)).map(trimmed).filter(Boolean);
  return [...q.matchAll(/(-?)(?:"([^"]*)"|([^\s"()]+))/g)]
    .filter(([, not, , word]) => !not && word !== "OR" && word !== "AND" && !word?.startsWith("-") && !(word && OPERATOR.test(word)))
    .map(([, , phrase, word]) => trimmed(phrase ?? word ?? ""))
    .filter(Boolean);
}

const trimmed = (word: string): string => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "");

/**
 * Turn what someone typed into GDELT's query syntax. All plain words have to
 * match, in any order. Text that already uses quotes or brackets is passed
 * through, so GDELT operators such as ("wild fire" OR bushfire) work.
 */
export function buildGdeltQuery(query: SearchQuery): string {
  const q = query.q.trim();
  let keyword = q;
  if (isPlain(q)) {
    const plain = plainWords(q);
    // GDELT refuses words of one or two letters, unless they are part of a phrase.
    const phrase = plain.some((w) => w !== "OR" && [...w].length < 3) && !plain.some((w) => w === "OR" || w.startsWith("-") || OPERATOR.test(w));
    const words = phrase ? [`"${q.replace(/\s+/g, " ")}"`] : plain.map((w) => (w === "OR" || OPERATOR.test(w) || WORD.test(w) ? w : w.replace(/^(-?)(.*)$/, '$1"$2"')));
    keyword = words.includes("OR") ? `(${words.join(" ")})` : words.join(" ");
  }
  return query.country ? `${keyword} sourcecountry:${query.country.code}` : keyword;
}

/** One key per distinct search, so equivalent searches share a cache entry. */
export function queryKey(query: SearchQuery): string {
  const q = query.q.trim().replace(/\s+/g, " ");
  // Operators such as OR are case-sensitive; plain words are not.
  const normal = isPlain(q) && !/\bOR\b/.test(q) ? q.toLowerCase() : q;
  return JSON.stringify([normal, query.timespan, query.country?.code ?? "", query.range?.from, query.range?.to, query.domain, query.language?.toLowerCase()]);
}

/** Read a page URL. Anything unusable falls back to its default. */
export function queryFromParams(params: URLSearchParams): SearchQuery {
  const q = params.get("q")?.trim() ?? "";
  const timespan = params.get("timespan");
  const filters = searchFilters(params);
  return {
    ...(typeof filters === "string" ? {} : filters),
    q: keywordProblem(q) === null ? q : DEFAULT_KEYWORD,
    timespan: isTimespan(timespan) ? timespan : DEFAULT_TIMESPAN,
    country: findCountry(params.get("country")) ?? null,
  };
}

export function paramsFromQuery(query: SearchQuery): URLSearchParams {
  const params = new URLSearchParams({ q: query.q, timespan: query.timespan });
  if (query.country) params.set("country", query.country.name);
  if (query.range) {
    params.set("from", query.range.from);
    params.set("to", query.range.to);
  }
  if (query.domain) params.set("domain", query.domain);
  if (query.language) params.set("language", query.language);
  return params;
}
