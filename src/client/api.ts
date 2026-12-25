import { paramsFromQuery, type SearchQuery } from "../shared/query.ts";
import type { ErrorResponse, NewsResponse, TopResponse, Translation } from "../shared/types.ts";

export type Failure = ErrorResponse["error"] | { code: "offline"; message: string };

export class ApiError extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure.message);
    this.failure = failure;
  }
}

/**
 * Get the articles for a search. Without `wait`, the answer comes at once but
 * may be marked pending; with it, GDELT's full-text results are waited for.
 */
export async function fetchNews(
  query: SearchQuery,
  { refresh, wait }: { refresh: boolean; wait: boolean },
  signal: AbortSignal,
): Promise<NewsResponse> {
  const params = paramsFromQuery(query);
  if (refresh) params.set("refresh", "1");
  if (wait) params.set("wait", "1");
  const news = await get<NewsResponse>(`/api/news?${params}`, signal);
  if (!news) throw new ApiError({ code: "internal", message: "The server sent an empty answer." });
  return news;
}

/** Get what the server already has, without asking GDELT. Null if that is nothing. */
export function fetchQuick(query: SearchQuery, signal: AbortSignal): Promise<NewsResponse | null> {
  const params = paramsFromQuery(query);
  params.set("quick", "1");
  return get<NewsResponse>(`/api/news?${params}`, signal);
}

export async function fetchTop(signal: AbortSignal): Promise<TopResponse> {
  const top = await get<TopResponse>("/api/top", signal);
  if (!top) throw new ApiError({ code: "internal", message: "The server sent an empty answer." });
  return top;
}

async function get<T>(address: string, signal: AbortSignal): Promise<T | null> {
  let response: Response;
  try {
    response = await fetch(address, { signal });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ApiError({ code: "offline", message: "The server could not be reached." });
  }
  if (response.status === 204) return null;
  const body: unknown = await response.json().catch(() => null);
  if (response.ok && body) return body as T;
  const failure = (body as ErrorResponse | null)?.error;
  throw new ApiError(
    failure ?? { code: "internal", message: `The server answered with HTTP ${response.status}.` },
  );
}

/** Receive the headlines of a search in English, a few at a time. */
export async function fetchTranslations(
  query: SearchQuery,
  signal: AbortSignal,
  onBatch: (batch: Translation[]) => void,
): Promise<void> {
  const response = await fetch(`/api/translations?${paramsFromQuery(query)}`, { signal });
  if (!response.ok || !response.body) return;
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (text + value).split("\n");
    text = lines.pop() ?? "";
    for (const line of lines) onBatch(JSON.parse(line) as Translation[]);
  }
}
