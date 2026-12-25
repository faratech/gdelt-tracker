export interface Article {
  url: string;
  title: string;
  /** When GDELT first saw the article, in epoch milliseconds. Null if unreadable. */
  seenAt: number | null;
  image: string | null;
  domain: string;
  language: string;
  /** Country the outlet publishes from; empty when GDELT does not know. */
  country: string;
  /** 0 to 10, from how closely the headline matches the search. */
  relevance: number;
}

export interface NewsResponse {
  query: { q: string; timespan: string; country: string | null };
  /** When GDELT answered, in epoch milliseconds. */
  fetchedAt: number;
  /** True when GDELT could not be reached and this is an earlier answer. */
  stale: boolean;
  /** True when the server is running on recorded sample data. */
  sample: boolean;
  /** True when /api/translations can translate the headlines. */
  translates: boolean;
  /**
   * True when these are only the server's own headline matches from the last
   * day. Ask again with wait=1 to add GDELT's full-text results.
   */
  pending: boolean;
  /** True when there may be more articles than are given here. */
  capped: boolean;
  articles: Article[];
}

/** One headline in English. /api/translations sends a list of these on each line. */
export interface Translation {
  url: string;
  title: string;
}

export type ErrorCode =
  | "bad_request"
  | "rate_limited"
  | "upstream_busy"
  | "upstream_failed"
  | "not_found"
  | "internal";

export interface ErrorResponse {
  error: { code: ErrorCode; message: string; retryAfter?: number };
}
