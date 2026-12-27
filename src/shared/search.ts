import { DAY } from "./time.ts";

/** Calendar dates are inclusive in links and forms and always refer to UTC. */
export interface DateRange {
  from: string;
  to: string;
}

export interface SearchFilters {
  range?: DateRange;
  domain?: string;
  language?: string;
}

export const archiveOnly = (filters: SearchFilters): boolean => !!(filters.range || filters.domain || filters.language);
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const bounds = ({ from, to }: DateRange) => ({ from: Date.parse(from), to: Date.parse(to) + DAY });
const dateOK = (date: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && utcDay(Date.parse(date)) === date;

/** Used by both the search builder and the HTTP parser. */
export function searchFilters(params: URLSearchParams): SearchFilters | string {
  const from = params.get("from");
  const to = params.get("to");
  const filters: SearchFilters = {};
  if (from !== null || to !== null) {
    if (!from || !to || !dateOK(from) || !dateOK(to)) return "Choose a valid start and end date (YYYY-MM-DD).";
    if (from > to) return "The start date must come before or on the end date.";
    filters.range = { from, to };
  }
  const domain = params.get("domain")?.trim().toLowerCase().replace(/^www\./, "");
  if (domain) {
    if (domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(domain)) {
      return "Enter a publisher domain such as example.com, without a path.";
    }
    filters.domain = domain;
  }
  const language = params.get("language")?.trim();
  if (language) {
    if (language.length > 60 || !/^[\p{L}][\p{L}\p{M} ()'-]*$/u.test(language)) return "Enter a language name such as English.";
    filters.language = language;
  }
  return filters;
}

export function filterLabel({ range, domain, language }: SearchFilters): string {
  return [range && (range.from === range.to ? `${range.from} UTC` : `${range.from} – ${range.to} UTC`), domain, language].filter(Boolean).join(" · ");
}

export function buildKeywords(required: string, phrase: string, any: string, exclude: string): string {
  const words = (text: string) => text.replace(/["()]/g, " ").split(/\s+/).filter(Boolean);
  const alternatives = words(any);
  const exact = phrase.replaceAll('"', "").trim();
  return [required.trim(), exact && `"${exact}"`, alternatives.length > 1 ? `(${alternatives.join(" OR ")})` : alternatives[0],
    ...words(exclude).map((word) => `-${word.replace(/^-+/, "")}`)].filter(Boolean).join(" ");
}
