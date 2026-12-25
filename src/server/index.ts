import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzip } from "node:zlib";
import { findCountry } from "../shared/countries.ts";
import { keywordProblem, type SearchQuery } from "../shared/query.ts";
import { storyIn } from "../shared/links.ts";
import { isSection, type Section } from "../shared/sections.ts";
import { DAY, HOUR, isTimespan, MINUTE, TIMESPANS } from "../shared/time.ts";
import type { Article, CountsResponse, ErrorResponse, NewsResponse, StoryResponse, TopicsResponse, TopResponse } from "../shared/types.ts";
import { GdeltClient, NewsError } from "./gdelt.ts";
import { RateLimiter } from "./rateLimit.ts";
import { openArchive } from "./archive.ts";
import { Days, dayPage, inBrief, isDay } from "./dayPage.ts";
import { dayOf, endOf } from "./days.ts";
import { dailyFeed, storyFeed } from "./feed.ts";
import { fixtureGet } from "./fixture.ts";
import { PageKeeper, Pages } from "./pages.ts";
import { Previews } from "./preview.ts";
import { originOf, pathOf, robots, sitemap, storyPage } from "./storyPage.ts";
import { allStories, inTurns, newestStories, topStories, TopStories } from "./top.ts";
import { Translator, WorkerBackend } from "./translate/translator.ts";
import { loadAssets, serveAsset } from "./assets.ts";
import { Removals, shown, siteFrom, watchRemovals } from "./site.ts";

const env = process.env;
const port = intFromEnv("PORT", 8000);
const host = env.HOST ?? "0.0.0.0";
const sample = env.GDELT_FIXTURE === "1";
const trustProxy = env.TRUST_PROXY === "1";
const baseUrl = env.GDELT_API_BASE ?? "https://api.gdeltproject.org/api/v2/doc/doc";
if (!URL.canParse(baseUrl)) throw new Error("GDELT_API_BASE is not a valid URL");

const translator =
  env.TRANSLATE === "0"
    ? null
    : new Translator(new WorkerBackend(env.TRANSLATE_DIR || join(tmpdir(), "gdelt-tracker-models")));
const gdelt = new GdeltClient({
  baseUrl,
  sample,
  translates: translator !== null,
  ...(sample && {
    get: fixtureGet(readFileSync(new URL("./fixture.json", import.meta.url), "utf8")),
    spacingMs: 0,
  }),
});
const newsFolder = env.ARCHIVE_DIR || join(tmpdir(), "gdelt-tracker-news");
const archive =
  sample || env.ARCHIVE === "0"
    ? null
    : openArchive(join(newsFolder, "news.db"), Math.max(1, intFromEnv("ARCHIVE_DAYS", 7)));
/** The recording is of one search, so the bar is lower than for a day of all news. */
const SAMPLE_BAR = { outlets: 2, countries: 1 };
const site = siteFrom(env);
const removals = env.REMOVED_FILE ? watchRemovals(env.REMOVED_FILE, () => void top?.refresh()) : new Removals();
// Without an archive no stories are worked out, so none needs a page.
const pages = archive || sample ? new Pages(sample ? ":memory:" : join(newsFolder, "stories.db"), sample ? SAMPLE_BAR : undefined) : null;
const keeper = pages && new PageKeeper(pages, intFromEnv("STORY_DAYS", 365));
const previews = new Previews(site.name);
const days = pages && new Days(pages, site, removals);
const top = archive && keeper && new TopStories(archive, (a) => !removals.has(a), (stories, since) => keeper.keep(stories, since));
// The first start takes some seconds, and searches made meanwhile wait for it.
const archiveReady = Promise.race([archive?.loaded, new Promise((r) => setTimeout(r, 15_000).unref())]);
const quickLimiter = new RateLimiter(120, MINUTE);
const countLimiter = new RateLimiter(20, MINUTE);
const MAX_COUNTS = 20;
const MAX_SUMMARIES = 24;
const MAX_IN_SITEMAP = 10_000;
const MAX_IN_FEED = 50;
const DAYS_IN_FEED = 14;
const limiter = new RateLimiter(intFromEnv("GDELT_RATE_LIMIT", 20), MINUTE);
const assets = loadAssets(new URL("./public/", import.meta.url), site, pages !== null);

const STATUS = {
  bad_request: 400,
  not_found: 404,
  rate_limited: 429,
  internal: 500,
  upstream_failed: 502,
  upstream_busy: 503,
} as const;

const server = createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    if (error instanceof NewsError) return sendError(req, res, error);
    console.error(error);
    sendError(req, res, new NewsError("internal", "Something went wrong on the server."));
  });
});

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  if (!URL.canParse(req.url ?? "/", "http://localhost")) {
    throw new NewsError("bad_request", "That address is not valid.");
  }
  const url = new URL(req.url ?? "/", "http://localhost");

  switch (url.pathname) {
    case "/api/news":
      return news(req, res, url.searchParams);
    case "/api/top":
      return topNews(req, res, url.searchParams);
    case "/api/story":
      return story(req, res, url.searchParams);
    case "/api/topics":
      return topics(req, res, url.searchParams);
    case "/api/counts":
      return counts(req, res, url.searchParams);
    case "/api/translations":
      return translations(req, res, url.searchParams);
    case "/healthz":
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
      return;
    case "/robots.txt":
      return sendText(req, res, 200, "text/plain; charset=utf-8", robots(site, originOf(req, site, trustProxy)));
    case "/sitemap.xml":
      if (!site.open || !pages) break;
      limit(quickLimiter, req);
      return sendText(req, res, 200, "application/xml; charset=utf-8", sitemap(pages.latest(MAX_IN_SITEMAP), pages.days(), removals, originOf(req, site, trustProxy)));
    case "/day":
      if (!pages) break;
      if (sample) await sampleTop(null);
      res.writeHead(302, { Location: `/day/${pages.days().at(-1) ?? dayOf(Date.now())}`, "Cache-Control": "no-store" }).end();
      return;
    case "/feed.xml":
    case "/daily.xml":
      if (!pages) break;
      limit(quickLimiter, req);
      if (sample) await sampleTop(null);
      return sendText(req, res, 200, "application/rss+xml; charset=utf-8", url.pathname === "/feed.xml" ? bigStories(pages, originOf(req, site, trustProxy)) : eachDay(pages, originOf(req, site, trustProxy)));
    case "/index.php":
      // Links shared from the PHP version.
      res.writeHead(301, { Location: `/${url.search}` }).end();
      return;
  }
  const name = storyIn(url.pathname);
  if (name) return storyHtml(req, res, name);
  const day = /^\/day\/([\d-]{10})$/.exec(url.pathname)?.[1];
  if (day && isDay(day) && pages && days) return dayHtml(req, res, day, pages, days);
  const pictured = /^\/preview\/([0-9a-z]{1,12})\.png$/.exec(url.pathname)?.[1];
  if (pictured) return preview(req, res, pictured);
  if (!serveAsset(assets, url.pathname, req, res)) {
    throw new NewsError("not_found", "There is nothing at this address.");
  }
}

async function news(req: IncomingMessage, res: ServerResponse, params: URLSearchParams) {
  const query = parseQuery(params);
  const refresh = params.get("refresh") === "1";

  limit(quickLimiter, req);
  await archiveReady;

  let full = gdelt.cached(query, refresh);
  if (params.get("quick") === "1") {
    // Only what is in memory: an open page asks often, and must not use up GDELT's limit.
    const known = combine(query, full);
    if (known) sendJson(req, res, 200, known);
    else res.writeHead(204).end();
    return;
  }
  if (!full && params.get("wait") !== "1") {
    const quick = combine(query, undefined);
    if (quick) return sendJson(req, res, 200, quick);
  }
  if (!full) {
    // Cached answers cost nothing, so only searches that reach GDELT are counted.
    limit(limiter, req);
    const left = new AbortController();
    res.on("close", () => left.abort());
    full = await gdelt.search(query, refresh, left.signal);
  }
  sendJson(req, res, 200, combine(query, full));
}

async function topNews(req: IncomingMessage, res: ServerResponse, params: URLSearchParams) {
  const section = params.get("section");
  if (section !== null && !isSection(section)) throw new NewsError("bad_request", "Unknown section.");
  limit(quickLimiter, req);
  await archiveReady;
  const found = sample ? await sampleTop(section) : await top?.get(section);
  // Without an archive there is nothing to work them out from.
  const response: TopResponse = found ?? { hours: 0, fetchedAt: Date.now(), sample, stories: [] };
  const stories = response.stories.map((articles) => shown(articles, site, removals)).filter((articles) => articles.length > 0);
  sendJson(req, res, 200, { ...response, stories });
}

/** A story with a page of its own, less what is not to be shown. */
async function pageOf(name: string) {
  // The first start may still be working out the stories.
  if (sample) await sampleTop(null);
  const page = pages?.find(name);
  const articles = page ? shown(page.articles, site, removals) : [];
  return page && articles.length > 0 ? { ...page, articles, path: pathOf(page, removals) } : null;
}

async function story(req: IncomingMessage, res: ServerResponse, params: URLSearchParams) {
  limit(quickLimiter, req);
  const page = await pageOf(params.get("id") ?? "");
  if (!page) throw new NewsError("not_found", "This story is not available.");
  const response: StoryResponse = { path: page.path, articles: page.articles };
  sendJson(req, res, 200, response);
}

/** The page of one story, which can be read before any script has run, or without one. */
async function storyHtml(req: IncomingMessage, res: ServerResponse, name: string) {
  limit(quickLimiter, req);
  const page = await pageOf(name);
  const { html = "", policy = "" } = assets.get("/index.html") ?? {};
  res.setHeader("Content-Security-Policy", policy);
  sendText(req, res, page ? 200 : 404, "text/html; charset=utf-8", page ? storyPage(html, page, site, originOf(req, site, trustProxy)) : html);
}

async function dayHtml(req: IncomingMessage, res: ServerResponse, day: string, pages: Pages, days: Days) {
  limit(quickLimiter, req);
  if (sample) await sampleTop(null);
  const stories = days.of(day);
  const { html = "", policy = "" } = assets.get("/day.html") ?? {};
  res.setHeader("Content-Security-Policy", policy);
  sendText(req, res, stories.length > 0 ? 200 : 404, "text/html; charset=utf-8", dayPage(html, day, stories, pages.days(), site, originOf(req, site, trustProxy)));
}

function bigStories(pages: Pages, origin: string): string {
  const entries = pages.noted(MAX_IN_FEED).flatMap((page) => {
    const articles = shown(page.articles, site, removals);
    return articles.length > 0 ? [{ id: page.id, notedAt: page.notedAt, path: pathOf(page, removals), ...inBrief(articles) }] : [];
  });
  return storyFeed(entries, site, origin);
}

function eachDay(pages: Pages, origin: string): string {
  const over = pages.days().filter((day) => endOf(day) <= Date.now()).slice(-DAYS_IN_FEED).reverse();
  return dailyFeed(over.flatMap((day) => ({ day, stories: days?.of(day) ?? [] })).filter((d) => d.stories.length > 0), site, origin);
}

async function preview(req: IncomingMessage, res: ServerResponse, name: string) {
  limit(quickLimiter, req);
  const page = await pageOf(name);
  if (!page) throw new NewsError("not_found", "This story is not available.");
  const png = await previews.get(`${page.id} ${page.changedAt} ${page.articles.length}`, page.articles);
  if (res.destroyed) return;
  res.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length, "Cache-Control": "public, max-age=3600" });
  res.end(req.method === "HEAD" ? undefined : png);
}

async function sampleTop(section: Section | null): Promise<TopResponse> {
  const news = await gdelt.search({ q: "earthquake", timespan: "7d", country: null });
  const stories = await topStories(news.articles, SAMPLE_BAR);
  if (keeper) await inTurns(keeper.keep(allStories(stories), Date.now() - 8 * DAY));
  return {
    hours: (7 * DAY) / HOUR,
    fetchedAt: news.fetchedAt,
    sample,
    stories: section ? stories.sections[section] : stories.top,
  };
}

/** Count what each saved search has gained since it was last looked at. */
async function counts(req: IncomingMessage, res: ServerResponse, params: URLSearchParams) {
  const response: CountsResponse = { counts: [] };
  for await (const { found, since } of savedSearches(req, params)) response.counts.push(found && gained(found, since));
  sendJson(req, res, 200, response);
}

/** The newest stories of each saved search. */
async function topics(req: IncomingMessage, res: ServerResponse, params: URLSearchParams) {
  const response: TopicsResponse = { topics: [] };
  for await (const { found, since } of savedSearches(req, params)) {
    response.topics.push(found && { fresh: gained(found, since), stories: await newestStories(found) });
  }
  sendJson(req, res, 200, response);
}

const gained = (articles: Article[], since: number): number => articles.filter((a) => (a.seenAt ?? 0) > since).length;

/** Each search in the request, with what the archive has for it. */
async function* savedSearches(req: IncomingMessage, params: URLSearchParams): AsyncGenerator<{ found: Article[] | null; since: number }> {
  limit(countLimiter, req);
  const searches = params.getAll("s").map((s) => new URLSearchParams(s));
  if (searches.length > MAX_COUNTS) throw new NewsError("bad_request", `Ask about ${MAX_COUNTS} searches or fewer.`);
  const asked = searches.map((s) => ({ query: parseQuery(s), since: Number(s.get("since")) }));
  await archiveReady;
  for (const { query, since } of asked) {
    const found = archive?.search(query)?.articles;
    yield { found: found ? shown(found, site, removals) : null, since };
    // Let other requests in between.
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function limit(rate: RateLimiter, req: IncomingMessage): void {
  const wait = rate.hit(clientAddress(req));
  if (wait > 0) throw new NewsError("rate_limited", "That is a lot of searches in a minute.", wait);
}

/** What to answer a search with, if anything is known yet. */
function combine(query: SearchQuery, full: NewsResponse | undefined): NewsResponse | undefined {
  const all = joined(query, full);
  return all && { ...all, articles: shown(all.articles, site, removals) };
}

/** Join GDELT's results, if there are any yet, with the server's own headline matches. */
function joined(query: SearchQuery, full: NewsResponse | undefined): NewsResponse | undefined {
  const quick = archive?.search(query);
  if (!quick) return full;
  const base: NewsResponse = full ?? {
    query: { q: query.q, timespan: query.timespan, country: query.country?.name ?? null },
    fetchedAt: quick.updatedAt,
    stale: false,
    sample: false,
    translates: translator !== null,
    pending: true,
    capped: false,
    coveredFrom: null,
    articles: [],
  };
  // GDELT's results come without summaries.
  const summaries = new Map(quick.articles.map((a) => [a.url, a.summary]));
  const urls = new Set(base.articles.map((a) => a.url));
  const titles = new Set(base.articles.map((a) => a.title.toLowerCase()));
  const extra = quick.articles.filter((a) => !urls.has(a.url) && !titles.has(a.title.toLowerCase()));
  // GDELT gives its best matches, not its newest, so a capped answer may miss any hour.
  const complete = full !== undefined && !full.capped && !full.stale;
  const start = Date.now() - TIMESPANS[query.timespan].ms;
  const reached = quick.capped ? (quick.articles.at(-1)?.seenAt ?? 0) : quick.coveredFrom;
  return {
    ...base,
    capped: base.capped || quick.capped,
    coveredFrom: !complete && reached > start + HOUR ? reached : null,
    articles: [...base.articles.map((a) => (a.summary ? a : { ...a, summary: summaries.get(a.url) ?? "" })), ...extra],
  };
}

/**
 * Send the headlines of a search already made, in English, as they are ready,
 * or the summaries of a few of its articles, given by `url`. Only what GDELT
 * supplied is translated, never text from the request.
 */
async function translations(req: IncomingMessage, res: ServerResponse, params: URLSearchParams) {
  const query = parseQuery(params);
  const news = combine(query, gdelt.last(query));
  if (!translator || !news) throw new NewsError("not_found", "There is nothing to translate.");
  const urls = new Set(params.getAll("url").slice(0, MAX_SUMMARIES));
  const batches = (signal: AbortSignal) =>
    urls.size > 0
      ? translator.translate(news.articles.filter((a) => urls.has(a.url)), "summary", signal)
      : translator.translate(newest(news.articles), "title", signal);
  const left = new AbortController();
  res.on("close", () => left.abort());
  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.flushHeaders();
  try {
    for await (const batch of batches(left.signal)) {
      if (!res.write(`${JSON.stringify(batch)}\n`)) await once(res, "drain", { signal: left.signal });
    }
  } catch (error) {
    if (!left.signal.aborted) throw error;
  }
  res.end();
}

/** The order most lists are read in. */
const newest = (articles: Article[]): Article[] => articles.toSorted((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));

function parseQuery(params: URLSearchParams): SearchQuery {
  const q = (params.get("q") ?? "").trim();
  const problem = keywordProblem(q);
  if (problem) throw new NewsError("bad_request", problem);

  const timespan = params.get("timespan") ?? "24h";
  if (!isTimespan(timespan)) throw new NewsError("bad_request", "Unknown time range.");

  const name = params.get("country");
  const country = name ? findCountry(name) : null;
  if (country === undefined) throw new NewsError("bad_request", "Unknown country.");
  return { q, timespan, country };
}

function clientAddress(req: IncomingMessage): string {
  if (trustProxy) {
    // The last entry is the one our own proxy added; earlier ones can be forged.
    const forwarded = req.headers["x-forwarded-for"];
    const last = (Array.isArray(forwarded) ? forwarded.join(",") : forwarded)?.split(",").at(-1)?.trim();
    if (last) return last;
  }
  return req.socket.remoteAddress ?? "unknown";
}

function sendJson(req: IncomingMessage, res: ServerResponse, status: number, body: unknown): void {
  send(req, res, status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, JSON.stringify(body));
}

function sendText(req: IncomingMessage, res: ServerResponse, status: number, type: string, text: string): void {
  send(req, res, status, { "Content-Type": type, "Cache-Control": "no-cache" }, text);
}

function send(req: IncomingMessage, res: ServerResponse, status: number, headers: Record<string, string>, text: string): void {
  if (res.headersSent || res.destroyed) return;
  const body = Buffer.from(text);
  if (body.length > 1024 && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
    gzip(body, (error, zipped) => {
      if (res.destroyed) return;
      res.writeHead(status, {
        ...headers,
        Vary: "Accept-Encoding",
        ...(!error && { "Content-Encoding": "gzip" }),
      });
      res.end(error ? body : zipped);
    });
    return;
  }
  res.writeHead(status, headers).end(body);
}

function sendError(req: IncomingMessage, res: ServerResponse, error: NewsError): void {
  if (error.retryAfter !== undefined && !res.headersSent) res.setHeader("Retry-After", error.retryAfter);
  const body: ErrorResponse = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.retryAfter !== undefined && { retryAfter: error.retryAfter }),
    },
  };
  sendJson(req, res, STATUS[error.code], body);
}

function intFromEnv(name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a whole number`);
  return value;
}

server.listen(port, host, () => {
  const address = server.address();
  const actual = typeof address === "object" && address ? address.port : port;
  console.log(`GDELT tracker on http://localhost:${actual}${sample ? " (sample data)" : ""}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
