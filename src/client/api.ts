import { paramsFromQuery, type SearchQuery } from "../shared/query.ts";
import type { ErrorResponse, NewsResponse } from "../shared/types.ts";

export type Failure = ErrorResponse["error"] | { code: "offline"; message: string };

export class ApiError extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure.message);
    this.failure = failure;
  }
}

export async function fetchNews(
  query: SearchQuery,
  refresh: boolean,
  signal: AbortSignal,
): Promise<NewsResponse> {
  const params = paramsFromQuery(query);
  if (refresh) params.set("refresh", "1");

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
