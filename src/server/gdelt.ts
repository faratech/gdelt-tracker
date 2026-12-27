import { findCountry } from "../shared/countries.ts";
import { buildGdeltQuery, MAX_RECORDS, queryKey, type SearchQuery } from "../shared/query.ts";
import { DAY, MINUTE, parseSeenDate, TIMESPANS, type Timespan } from "../shared/time.ts";
import type { Article, ErrorCode, NewsResponse } from "../shared/types.ts";
import { Cache } from "./cache.ts";
import { httpGet, type Get, type Reply } from "./httpGet.ts";
import { scorer } from "./relevance.ts";

/** GDELT publishes every 15 minutes, so asking sooner returns the same thing. */
const FRESH_MS = 15 * MINUTE;
/** An explicit refresh may ask again once the answer is this old. */
const REFRESH_MS = 2 * MINUTE;
/** How old an answer may be and still stand in when GDELT is unreachable. */
const STALE_MS = DAY;

export class NewsError extends Error {
  readonly code: ErrorCode;
  readonly retryAfter: number | undefined;

  constructor(code: ErrorCode, message: string, retryAfter?: number) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** A failure worth another try: a 429, a 5xx, a timeout or a dropped connection. */
class TransientError extends Error {
  readonly throttled: boolean;
  constructor(message: string, throttled = false) {
    super(message);
    this.throttled = throttled;
  }
}

export interface GdeltOptions {
  baseUrl: string;
  /** Minimum gap between requests. GDELT allows one every 5 seconds. */
  spacingMs?: number;
  attemptTimeoutMs?: number;
  /** Give up on a search after this long, counted from when it reaches the front. */
  deadlineMs?: number;
  maxQueued?: number;
  cacheEntries?: number;
  sample?: boolean;
  translates?: boolean;
  get?: Get;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

/** A search under way, given up when nobody is waiting for it any more. */
interface Job {
  result: Promise<NewsResponse>;
  readers: number;
  abandoned: AbortController;
}

export class GdeltClient {
  private readonly options: Required<GdeltOptions>;
  private readonly cache: Cache<NewsResponse>;
  private readonly inFlight = new Map<string, Job>();
  private tail: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private nextAllowedAt = 0;

  constructor(options: GdeltOptions) {
    this.options = {
      spacingMs: 5_500,
      attemptTimeoutMs: 25_000,
      deadlineMs: 60_000,
      maxQueued: 5,
      cacheEntries: 200,
      sample: false,
      translates: false,
      get: httpGet,
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: (message) => console.error(message),
      ...options,
    };
    this.cache = new Cache(this.options.cacheEntries, this.options.now);
  }

  /** The cached answer, if it is recent enough to use without asking GDELT. */
  cached(query: SearchQuery, refresh = false): NewsResponse | undefined {
    const maxAge = refresh ? REFRESH_MS : FRESH_MS;
    const exact = this.cache.get(queryKey(query), maxAge);
    return exact ? this.current(exact, query) : this.narrowed(query, maxAge);
  }

  private current(news: NewsResponse, query: SearchQuery): NewsResponse {
    const since = this.options.now() - TIMESPANS[query.timespan].ms;
    const articles = news.articles.filter((a) => a.seenAt === null || a.seenAt >= since);
    return articles.length === news.articles.length ? news : { ...news, articles };
  }

  /** Answer from a wider search, if that one found everything there was. */
  private narrowed(query: SearchQuery, maxAge: number): NewsResponse | undefined {
    const spans = Object.keys(TIMESPANS) as Timespan[];
    for (const timespan of spans.slice(spans.indexOf(query.timespan))) {
      for (const country of new Set([query.country, null])) {
        const wider = this.cache.get(queryKey({ ...query, timespan, country }), maxAge);
        if (!wider || wider.capped) continue;
        const since = this.options.now() - TIMESPANS[query.timespan].ms;
        return {
          ...wider,
          query: { q: query.q, timespan: query.timespan, country: query.country?.name ?? null },
          articles: wider.articles.filter(
            (a) => (a.seenAt ?? 0) >= since && (!query.country || a.country === query.country.name),
          ),
        };
      }
    }
    return undefined;
  }

  /** The last answer to a search, however old. */
  last(query: SearchQuery): NewsResponse | undefined {
    const news = this.cached(query) ?? this.cache.get(queryKey(query), STALE_MS);
    return news && this.current(news, query);
  }

  /** @param left Aborted when the reader goes away, so that others need not wait behind them. */
  async search(query: SearchQuery, refresh = false, left?: AbortSignal): Promise<NewsResponse> {
    const hit = this.cached(query, refresh);
    if (hit) return hit;

    const key = queryKey(query);
    const job = this.inFlight.get(key) ?? this.begin(key, query);
    job.readers++;
    const leave = (): void => {
      if (--job.readers > 0) return;
      job.abandoned.abort();
      if (this.inFlight.get(key) === job) this.inFlight.delete(key);
    };
    if (left?.aborted) leave();
    else left?.addEventListener("abort", leave, { once: true });
    try {
      return await job.result;
    } finally {
      left?.removeEventListener("abort", leave);
    }
  }

  private begin(key: string, query: SearchQuery): Job {
    const abandoned = new AbortController();
    const job: Job = {
      readers: 0,
      abandoned,
      result: this.load(key, query, abandoned.signal).finally(() => {
        if (this.inFlight.get(key) === job) this.inFlight.delete(key);
      }),
    };
    this.inFlight.set(key, job);
    return job;
  }

  private async load(key: string, query: SearchQuery, abandoned: AbortSignal): Promise<NewsResponse> {
    try {
      const articles = await this.enqueue(() => this.fetchWithRetry(query, abandoned));
      const response: NewsResponse = {
        query: { q: query.q, timespan: query.timespan, country: query.country?.name ?? null },
        fetchedAt: this.options.now(),
        stale: false,
        sample: this.options.sample,
        translates: this.options.translates,
        pending: false,
        coveredFrom: null,
        capped: articles.received >= MAX_RECORDS,
        articles: articles.list,
      };
      const current = this.current(response, query);
      this.cache.set(key, current);
      return current;
    } catch (error) {
      // A rejected search is the person's to fix; an old answer would hide that.
      if (error instanceof NewsError && error.code === "bad_request") throw error;
      const old = this.cache.get(key, STALE_MS);
      if (old) return { ...this.current(old, query), stale: true };
      throw error;
    }
  }

  /** Run jobs one at a time, refusing new ones once the queue is full. */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    if (this.queued >= this.options.maxQueued) {
      return Promise.reject(
        new NewsError("upstream_busy", "Too many searches are waiting for GDELT.", 30),
      );
    }
    this.queued++;
    const run = this.tail.then(job).finally(() => this.queued--);
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async fetchWithRetry(query: SearchQuery, abandoned: AbortSignal): Promise<ParsedArticles> {
    const { now, sleep, deadlineMs, log } = this.options;
    const given = once(abandoned).then(() => {
      throw new NewsError("upstream_failed", "Nobody is waiting for this search.");
    });
    given.catch(() => undefined);
    const giveUpAt = now() + deadlineMs;
    let throttled = false;

    for (let attempt = 1; ; attempt++) {
      const wait = this.nextAllowedAt - now();
      if (wait > 0) await Promise.race([sleep(wait), given]);
      if (abandoned.aborted) await given;
      try {
        return await Promise.race([this.fetchOnce(query), given]);
      } catch (error) {
        if (!(error instanceof TransientError)) throw error;
        throttled = error.throttled;
        log(`GDELT attempt ${attempt} failed: ${error.message}`);
        if (this.nextAllowedAt >= giveUpAt) break;
      }
    }
    throw throttled
      ? new NewsError("upstream_busy", "GDELT is limiting requests right now.", 30)
      : new NewsError("upstream_failed", "GDELT did not answer.", 30);
  }

  private async fetchOnce(query: SearchQuery): Promise<ParsedArticles> {
    const { baseUrl, now, spacingMs, attemptTimeoutMs } = this.options;
    const url = new URL(baseUrl);
    url.search = new URLSearchParams({
      query: buildGdeltQuery(query),
      mode: "artlist",
      format: "json",
      maxrecords: String(MAX_RECORDS),
      timespan: query.timespan,
    }).toString();

    let reply: Reply;
    // Set before as well as after, in case this is abandoned halfway.
    this.nextAllowedAt = now() + spacingMs;
    try {
      reply = await this.options.get(url, attemptTimeoutMs);
    } catch (error) {
      throw new TransientError(error instanceof Error ? error.message : String(error));
    } finally {
      this.nextAllowedAt = now() + spacingMs;
    }

    const { status, body } = reply;
    if (status === 429) throw new TransientError("429 Too Many Requests", true);
    if (status >= 500) throw new TransientError(`HTTP ${status}`);
    if (status >= 400) throw new NewsError("upstream_failed", `GDELT answered with HTTP ${status}.`);
    return parseArticleList(body, query.q);
  }
}

const once = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });

interface ParsedArticles {
  list: Article[];
  /** How many GDELT sent, before duplicates were removed. */
  received: number;
}

/** Turn GDELT's reply into articles, or into an error a person can act on. */
export function parseArticleList(body: string, keyword: string): ParsedArticles {
  const text = body.trim();
  if (text === "") return { list: [], received: 0 };
  if (!text.startsWith("{")) throw explainPlainText(text);

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // GDELT sometimes leaves raw control characters and stray escapes in titles.
    try {
      data = JSON.parse(
        text.replace(/[\u0000-\u001f]/g, " ").replace(/\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})|\\/g, (m) =>
          m === "\\" ? "\\\\" : m,
        ),
      );
    } catch {
      throw new TransientError("reply was not valid JSON");
    }
  }

  const raw = (data as { articles?: unknown }).articles;
  if (!Array.isArray(raw)) return { list: [], received: 0 };

  const urls = new Set<string>();
  const titles = new Set<string>();
  const list: Article[] = [];
  const score = scorer(keyword);
  // For each outlet keep the newest copy of a headline.
  const newestFirst = (raw as Record<string, unknown>[]).toSorted(
    (a, b) => (parseSeenDate(b.seendate) ?? 0) - (parseSeenDate(a.seendate) ?? 0),
  );
  for (const item of newestFirst) {
    const url = httpUrl(item.url);
    if (!url || urls.has(url)) continue;
    urls.add(url);
    const domain = str(item.domain) || new URL(url).hostname;
    const title = withoutOutlet(tidyTitle(str(item.title)), domain);
    const headline = `${domain} ${title.toLowerCase()}`;
    if (title !== "" && titles.has(headline)) continue;
    titles.add(headline);
    const country = str(item.sourcecountry);
    list.push({
      url,
      title: title || "Untitled article",
      summary: "",
      seenAt: parseSeenDate(item.seendate),
      image: httpUrl(item.socialimage),
      domain,
      language: str(item.language),
      country: isPlaceless(url) ? "" : (findCountry(country)?.name ?? country),
      relevance: score(title),
    });
  }
  return { list, received: raw.length };
}

/** GDELT reports problems with a search as a line of text and a 200 status. */
function explainPlainText(text: string): Error {
  if (/limit requests/i.test(text)) return new TransientError("rate limit message", true);
  if (/too short|too common/i.test(text)) {
    return new NewsError("bad_request", "GDELT needs a longer or less common search term.");
  }
  if (/too long/i.test(text)) return new NewsError("bad_request", "GDELT needs a shorter search term.");
  if (text.startsWith("<")) return new TransientError("reply was an HTML page");
  return new NewsError(
    "bad_request",
    "GDELT could not read that search. Try plain words without symbols.",
  );
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function httpUrl(value: unknown): string | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
}

/**
 * One syndicated network runs over 70 sites named after places it does not publish
 * from, such as kenyastar.com and iraqsun.com. All carry the same articles, so
 * counting them by name would spread every story across the world. Only their
 * addresses look like this: /news/278812345/some-headline
 */
export const isPlaceless = (url: string): boolean => /^https?:\/\/(www\.)?[^/.]+\.(com|net)\/news\/\d{9}\/[^/]+$/.test(url);

/** GDELT puts spaces around punctuation ("2 . 7 - magnitude , says"). Undo that. */
export function tidyTitle(title: string): string {
  return title
    .replace(/\s+/g, " ")
    .replace(/(\d) ([.,:]) (?=\d)/g, "$1$2")
    .replace(/ ([,.;:!?%)\]])(?= |$)/g, "$1")
    .replace(/([(\[¡¿]) /g, "$1")
    .replace(/(\p{L}) (['’]) (?=\p{L})/gu, "$1$2")
    .trim();
}

/** Cut the outlet's name from the end of a headline: "Floods kill 9 | Dunya News". */
export function withoutOutlet(title: string, domain: string): string {
  const parts = /^(.{15,}?)\s*([|｜]|\s[-–—]\s)\s*([^|｜]{2,40})$/u.exec(title);
  if (!parts) return title;
  const [, headline = title, sign = "", name = ""] = parts;
  const squash = (text: string): string => text.toLowerCase().normalize("NFD").replace(/[^\p{L}\p{N}]/gu, "").replace(/^the/, "");
  const [site, outlet] = [squash(domain.split(".").slice(0, -1).join("")), squash(name)];
  // After a dash there can be more of the headline, unless it is the name in the address.
  const named = outlet.length > 2 && (site.includes(outlet) || (site.length > 3 && outlet.includes(site)));
  return named || sign === "|" || sign === "｜" ? headline.trimEnd() : title;
}
