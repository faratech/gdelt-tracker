import { paramsFromQuery, type SearchQuery } from "../shared/query.ts";
import type { ErrorResponse, NewsResponse, Translation } from "../shared/types.ts";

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

  let response: Response;
  try {
    response = await fetch(`/api/news?${params}`, { signal });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ApiError({ code: "offline", message: "The server could not be reached." });
  }

  const body: unknown = await response.json().catch(() => null);
  if (response.ok && body) return body as NewsResponse;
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
