import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzip } from "node:zlib";
import { catalogFilter } from "./desk/catalog.ts";
import { briefLocation } from "./desk/location.ts";
import { coverage } from "../shared/coverage.ts";
import { EditionStream } from "./live.ts";
import { Metrics } from "./metrics.ts";
import { configuredBriefing, summaryEdition } from "./briefing.ts";
import { Unpublished } from "./desk/writer.ts";
import { deskPage, reportsFeed } from "./desk/page.ts";
import { openDesk, selection } from "./desk/service.ts";
import { newsDirectory } from "./storage.ts";
import { toMatch } from "./match.ts";
import { archiveOnly, bounds, searchFilters, utcDay } from "../shared/search.ts";
import type { PublisherCounts, ServiceStatus } from "../shared/types.ts";
import { findCountry } from "../shared/countries.ts";
import { keywordProblem, type SearchQuery } from "../shared/query.ts";
import { storyIn } from "../shared/links.ts";
import { classify, isSection, type Section } from "../shared/sections.ts";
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
import { loadAssets, serveAsset, setPagePolicy } from "./assets.ts";
import { Removals, shown, siteFrom, watchRemovals } from "./site.ts";

const env = process.env;
const port = intFromEnv("PORT", 8000);
const host = env.HOST ?? "0.0.0.0";
const sample = env.GDELT_FIXTURE === "1";
const recording = sample ? readFileSync(new URL("./fixture.json", import.meta.url), "utf8") : null;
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
  ...(recording && {
    get: fixtureGet(recording),
    spacingMs: 0,
  }),
});
const sampleArchive = recording ? new GdeltClient({
  baseUrl, sample: true, translates: !!translator, spacingMs: 0, get: fixtureGet(recording, true),
}) : null;
const retentionDays = sample ? 7 : Math.max(1, intFromEnv("ARCHIVE_DAYS", 7));
const newsFolder = sample || env.ARCHIVE === "0" ? "" : await newsDirectory(env);
const archive =
  sample || env.ARCHIVE === "0"
    ? null
    : openArchive(join(newsFolder, "news.db"), retentionDays);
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
const briefings = configuredBriefing(env);
const service = env.NEWS_DESK === "1" && !sample ? openDesk({
  briefings, folder: newsFolder, site, removals, pages, top,
  places: () => archive?.knowledge?.places,
  subjects: (group) => classify(group, archive?.knowledge?.topics, archive?.webNgrams?.signals).map((vote) => vote.section),
  perHour: !env.NEWS_DESK_PER_HOUR || env.NEWS_DESK_PER_HOUR === "auto" ? null : intFromEnv("NEWS_DESK_PER_HOUR", 0),
  days: intFromEnv("STORY_DAYS", 365),
}) : null;
if (service) void archiveReady.then(() => top?.get(null));
const revision = (at: number) => `${at}-${service?.publishedRevision() ?? 0}`;
const editions = top && new EditionStream(() => revision(top.status?.asOf ?? 0));
const summaryLimiter = new RateLimiter(briefings?.local ? 20 : briefings?.router ? 10 : 5, MINUTE);
const MAX_COUNTS = 20;
const MAX_SUMMARIES = 24;
const MAX_IN_SITEMAP = 10_000;
const MAX_IN_FEED = 50;
const DAYS_IN_FEED = 14;
const limiter = new RateLimiter(intFromEnv("GDELT_RATE_LIMIT", 20), MINUTE);
const assets = loadAssets(new URL("./public/", import.meta.url), site, pages !== null, !!service);

const STATUS = {
  bad_request: 400,
  not_found: 404,
  rate_limited: 429,
  internal: 500,
  upstream_failed: 502,
  upstream_busy: 503,
} as const;

const metrics = new Metrics();
const server = createServer((req, res) => {
  const began = performance.now();
  res.once("finish", () => metrics.record(performance.now() - began, res.statusCode));
  handle(req, res).catch((error: unknown) => {
    if (error instanceof Unpublished) return sendJson(req, res, 200, { report: null, withheld: true });
    if (error instanceof NewsError) return sendError(req, res, error);
    console.error(error);
    sendError(req, res, new NewsError("internal", "Something went wrong on the server."));
  });
});

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  if (!URL.canParse(req.url ?? "/", "http://localhost")) {
    throw new NewsError("bad_request", "That address is not valid.");
  }
  const url = new URL(req.url ?? "/", "http://localhost");
  const reportRequest = url.pathname === "/api/report";
  if (reportRequest && !service) throw new NewsError("not_found", "The news desk is disabled.");
  if (reportRequest && service && (req.method === "GET" || req.method === "HEAD")) {
    limit(quickLimiter, req);
    const name = url.searchParams.get("story") ?? "";
    if (!/^[a-z0-9]{1,12}$/u.test(name)) throw new NewsError("bad_request", "Choose a story.");
    const report = service.desk.get(pages?.idFor(name) ?? name);
    if (report && url.searchParams.get("since") === String(report.updatedAt)) return sendJson(req, res, 200, { current: true });
    return sendJson(req, res, 200, { report });
  }
  if (url.pathname === "/api/summary" || reportRequest) {
    if (!briefings) throw new NewsError("not_found", "AI summaries are disabled.");
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: reportRequest ? "GET, HEAD, POST" : "POST" }).end();
      return;
    }
    // Explicit action only. Cross-origin forms and link prefetches cannot
    // trigger inference. User-provided text is never forwarded to the model.
    if (req.headers["x-gdelt-request"] !== "summary" || req.headers["sec-fetch-site"] === "cross-site") {
      throw new NewsError("bad_request", "Request a summary from the story page.");
    }
    limit(quickLimiter, req);
    const params = url.searchParams;
    const story = params.get("story");
    const ids = params.getAll("source");
    const reserve = () => {
      const wait = summaryLimiter.hit(clientAddress(req));
      if (wait > 0) throw new NewsError("rate_limited", "Please wait a moment before requesting another summary.", wait);
    };
    let articles: Article[];
    if (story) {
      await archiveReady;
      if (reportRequest && service && params.get("selection") !== "1") {
        await top?.get(null);
        const page = await pageOf(story);
        if (!page) throw new NewsError("not_found", "This story is not available.");
        const current = service.editor.articles(page.id);
        // An old shared story can still be read without turning a request
        // from the archive into a newly published front-page article.
        if (current) return sendJson(req, res, 200, await service.desk.open(page.id, current, reserve));
        const report = service.desk.get(page.id) ?? await service.desk.request(null, page.articles, reserve);
        return sendJson(req, res, 200, { report });
      }
      const current = shown(await top?.reportsFor(story) ?? [], site, removals);
      articles = await summaryEdition(ids, current, async () => (await pageOf(story))?.articles ?? []);
    } else {
      const query = parseQuery(params);
      const news = archiveOnly(query) ? await localNews(query) : await combine(query, gdelt.last(query));
      articles = news?.articles ?? [];
    }
    if (reportRequest && service) {
      const report = await service.desk.request(null, selection(ids, articles, !story), reserve);
      return sendJson(req, res, 200, { report });
    }
    const brief = await briefings.summarize(ids, articles, reserve);
    const location = briefings.router ? briefLocation(brief, articles, archive?.knowledge?.places) : undefined;
    return sendJson(req, res, 200, location ? { ...brief, location } : brief);
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }

  switch (url.pathname) {
    case "/cover.png":
      return preview(req, res, null);
    case "/manifest.webmanifest":
      return sendText(req, res, 200, "application/manifest+json; charset=utf-8", JSON.stringify({
        name: site.name, short_name: site.name, id: "/", start_url: "/", scope: "/", display: "standalone",
        description: "Follow global news, compare sources and save stories to read offline.",
        theme_color: "#0c2030", background_color: "#fcfbf8",
        icons: [192, 512].map((size) => ({ src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: "image/png", purpose: "any maskable" })),
      }));
    case "/api/news":
      return news(req, res, url.searchParams);
    case "/api/top/live": {
      limit(quickLimiter, req);
      if (editions && req.method === "GET") editions.subscribe(res);
      else res.writeHead(204).end();
      return;
    }
    case "/api/top": {
      const data = await topNews(req, url.searchParams);
      if (editions) data.live = revision(data.fetchedAt);
      if (service) {
        data.previews = service.editor.previews(data.stories);
        data.storyIds = service.editor.storyIds(data.stories);
      }
      if (top && !url.searchParams.has("section")) {
        data.highlights = top.highlights(data.fetchedAt, (group) => shown(group, site, removals));
        if (service) for (const pick of data.highlights) pick.preview = service.editor.preview(pick.story);
      }
      return sendJson(req, res, 200, data);
    }
    case "/api/coverage":
      return coverageStats(req, res, url.searchParams);
    case "/api/story":
      return story(req, res, url.searchParams);
    case "/api/topics":
      return topics(req, res, url.searchParams);
    case "/api/counts":
      return counts(req, res, url.searchParams);
    case "/api/translations":
      return translations(req, res, url.searchParams);
    case "/api/status": {
      const progress = archive?.progress;
      const status: ServiceStatus = {
        mode: sample ? "sample" : archive ? "archive" : "search",
        retentionDays: sample || archive ? retentionDays : 0,
        checkedAt: progress?.updatedAt ?? null,
        latestFile: progress?.latestFile ?? null,
        metadataBatches: progress?.metadataBatches ?? 0,
        coveredFrom: progress?.coveredFrom ?? null,
        translations: !!translator,
        summaries: !!briefings,
        localSummaries: briefings?.local ?? false,
        openRouterSummaries: briefings?.router ?? false,
        newsDesk: !!service,
        ...(archive?.webNgrams && { webNgrams: {
          latest: archive.webNgrams.latest, oldest: archive.webNgrams.oldest, batches: archive.webNgrams.batches,
          documents: archive.webNgrams.documents, entries: archive.webNgrams.entries,
        } }),
        ...(top?.status && { newsroom: top.status }),
        ...(service && { newsDeskCoverage: service.editor.coverage() }),
        ...metrics.snapshot(),
      };
      return sendJson(req, res, 200, status);
    }
    case "/healthz":
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
      return;
    case "/robots.txt":
      return sendText(req, res, 200, "text/plain; charset=utf-8", robots(site, originOf(req, site, trustProxy)));
    case "/sitemap.xml":
      if (!site.open || !pages) break;
      limit(quickLimiter, req);
      return sendText(req, res, 200, "application/xml; charset=utf-8", sitemap(pages.latest(MAX_IN_SITEMAP), pages.days(), removals, originOf(req, site, trustProxy), service?.desk.latest(200)));
    case "/reports.xml": {
      if (!service) break;
      limit(quickLimiter, req);
      const { section } = catalogFilter(url.searchParams) ?? {};
      const feed = service.desk.browse({ section }, MAX_IN_FEED);
      return sendText(req, res, 200, "application/rss+xml; charset=utf-8", reportsFeed(feed.reports, originOf(req, site, trustProxy), site, section));
    }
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
  const reportPage = /^\/reports(?:\/([0-9a-z]{1,12})(?:\/[^/]+)?)?\/?$/u.exec(url.pathname);
  if (reportPage && service) {
    limit(quickLimiter, req);
    const id = reportPage[1];
    const report = id ? service.desk.get(id) : null;
    if (id && !report) throw new NewsError("not_found", "This report is no longer available.");
    const { html = "", policy = "" } = assets.get("/desk.html") ?? {};
    setPagePolicy(res, policy);
    const filter = report ? undefined : catalogFilter(url.searchParams);
    const archivePage = filter && service.desk.browse(filter);
    const recent = report ? service.desk.latest(4) : archivePage?.reports ?? service.editor.frontPage();
    return sendText(req, res, 200, "text/html; charset=utf-8", deskPage(
      html, site, originOf(req, site, trustProxy), recent, report, report || archivePage ? undefined : service.editor.coverage(), archivePage,
    ));
  }
  const name = storyIn(url.pathname);
  if (name) return storyHtml(req, res, name);
  const day = /^\/day\/([\d-]{10})$/.exec(url.pathname)?.[1];
  if (day && isDay(day) && pages && days) return dayHtml(req, res, day, pages, days);
  const pictured = /^\/preview\/(report-)?([0-9a-z]{1,12})\.png$/.exec(url.pathname);
  if (pictured) return preview(req, res, pictured[2]!, !!pictured[1]);
  // Start the front page request alongside the app bundle. A search or saved
  // view has its own data and must not request the front page speculatively.
  if (req.method === "GET" && url.pathname === "/" && !url.search && (archive || sample)) {
    res.setHeader("Link", "</api/top>; rel=preload; as=fetch; crossorigin");
  }
  if (!serveAsset(assets, url.pathname, req, res)) {
    throw new NewsError("not_found", "There is nothing at this address.");
  }
}

async function news(req: IncomingMessage, res: ServerResponse, params: URLSearchParams) {
  const query = parseQuery(params);
  const refresh = params.get("refresh") === "1";

  limit(quickLimiter, req);
  await archiveReady;

  if (archiveOnly(query)) return sendJson(req, res, 200, await localNews(query));
  let full = gdelt.cached(query, refresh);
  if (params.get("quick") === "1") {
    // Only what is in memory: an open page asks often, and must not use up GDELT's limit.
    const known = await combine(query, full);
    if (known) sendJson(req, res, 200, known);
    else res.writeHead(204).end();
    return;
  }
  if (!full && params.get("wait") !== "1") {
    const quick = await combine(query, undefined);
    if (quick) return sendJson(req, res, 200, quick);
  }
  if (!full) {
    // Cached answers cost nothing, so only searches that reach GDELT are counted.
    limit(limiter, req);
    const left = new AbortController();
    res.on("close", () => left.abort());
    full = await gdelt.search(query, refresh, left.signal);
  }
  sendJson(req, res, 200, await combine(query, full));
}

async function topNews(req: IncomingMessage, params: URLSearchParams): Promise<TopResponse> {
  const section = params.get("section");
  if (section !== null && !isSection(section)) throw new NewsError("bad_request", "Unknown section.");
  limit(quickLimiter, req);
  await archiveReady;
  const found = sample ? await sampleTop(section) : await top?.get(section);
  // Without an archive there is nothing to work them out from.
  const response: TopResponse = found ?? { hours: 0, fetchedAt: Date.now(), sample, stories: [] };
  const stories = response.stories.map((articles) => shown(articles, site, removals)).filter((articles) => articles.length > 0);
  return { ...response, stories };
}

/** Aggregate the same publication-safe reports exposed by the existing APIs.
 * This endpoint never spends an upstream full-text request. */
async function coverageStats(req: IncomingMessage, res: ServerResponse, params: URLSearchParams) {
  limit(countLimiter, req);
  if (!params.has("q")) {
    if (["from", "to", "country", "domain", "language", "timespan"].some((name) => params.has(name))) {
      throw new NewsError("bad_request", "Include a keyword when filtering the archive.");
    }
    const data = await topNews(req, params);
    const period = { from: data.fetchedAt - data.hours * HOUR, to: data.fetchedAt };
    return sendJson(req, res, 200, { ...coverage(data.stories.flat(), period), sample, fetchedAt: data.fetchedAt, source: "top" });
  }
  const query = parseQuery(params);
  if (params.has("section") || !toMatch(query.q)) throw new NewsError("bad_request", "Use an archive search or a section.");
  await archiveReady;
  const data = await localNews(query);
  const period = query.range ? bounds(query.range) : { from: data.fetchedAt - TIMESPANS[query.timespan].ms, to: data.fetchedAt };
  period.to = Math.min(period.to, Date.now());
  sendJson(req, res, 200, { ...coverage(data.articles, period), sample, fetchedAt: data.fetchedAt, source: "archive", capped: data.capped, coveredFrom: data.coveredFrom });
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
  const response: StoryResponse = { path: page.path, articles: page.articles, preview: service?.editor.edition(page.id) };
  sendJson(req, res, 200, response);
}

/** The page of one story, which can be read before any script has run, or without one. */
async function storyHtml(req: IncomingMessage, res: ServerResponse, name: string) {
  limit(quickLimiter, req);
  const page = await pageOf(name);
  const { html = "", policy = "" } = assets.get("/index.html") ?? {};
  setPagePolicy(res, policy);
  sendText(req, res, page ? 200 : 404, "text/html; charset=utf-8", page ? storyPage(html, page, site, originOf(req, site, trustProxy), service?.editor.edition(page.id)) : html);
}

async function dayHtml(req: IncomingMessage, res: ServerResponse, day: string, pages: Pages, days: Days) {
  limit(quickLimiter, req);
  if (sample) await sampleTop(null);
  const stories = days.of(day);
  const { html = "", policy = "" } = assets.get("/day.html") ?? {};
  setPagePolicy(res, policy);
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

async function preview(req: IncomingMessage, res: ServerResponse, name: string | null, article = false) {
  limit(quickLimiter, req);
  const report = article && name ? service?.desk.get(name) : null;
  const page = name ? await pageOf(name) : null;
  if (article ? !report : name && !page) throw new NewsError("not_found", "This story is not available.");
  const png = report
    ? await previews.get(`report ${report.id} ${report.updatedAt}`, page?.articles ?? [], { headline: report.headline, sourceCount: report.sources.length })
    : page
      ? await previews.get(`${page.id} ${page.changedAt} ${page.articles.length}`, page.articles)
      : await previews.get("cover", []);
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
  if (params.get("byPublisher") === "1") response.byPublisher = [];
  for await (const { found, since } of savedSearches(req, params)) response.counts.push(gained(found, since, response.byPublisher));
  sendJson(req, res, 200, response);
}

/** The newest stories of each saved search. */
async function topics(req: IncomingMessage, res: ServerResponse, params: URLSearchParams) {
  const response: TopicsResponse = { topics: [] };
  if (params.get("byPublisher") === "1") response.byPublisher = [];
  for await (const { found, since } of savedSearches(req, params)) {
    const fresh = gained(found, since, response.byPublisher);
    response.topics.push(found && fresh !== null ? { fresh, stories: await newestStories(found, !!response.byPublisher) } : null);
  }
  sendJson(req, res, 200, response);
}

function gained(articles: Article[] | null, since: number, details?: (PublisherCounts | null)[]): number | null {
  if (!articles) {
    details?.push(null);
    return null;
  }
  const counts = details && new Map<string, number>();
  let total = 0;
  for (const { seenAt, domain } of articles) {
    if ((seenAt ?? 0) > since) {
      total++;
      if (counts) counts.set(domain, (counts.get(domain) ?? 0) + 1);
    }
  }
  if (counts) details?.push([...counts]);
  return total;
}

/** Each search in the request, with what the archive has for it. */
async function* savedSearches(req: IncomingMessage, params: URLSearchParams): AsyncGenerator<{ found: Article[] | null; since: number }> {
  limit(countLimiter, req);
  const searches = params.getAll("s").map((s) => new URLSearchParams(s));
  if (searches.length > MAX_COUNTS) throw new NewsError("bad_request", `Ask about ${MAX_COUNTS} searches or fewer.`);
  const asked = searches.map((s) => ({ query: parseQuery(s), since: Number(s.get("since")) }));
  await archiveReady;
  for (const { query, since } of asked) {
    if (query.range && bounds(query.range).to <= Date.now() - retentionDays * DAY) {
      yield { found: null, since };
      continue;
    }
    let found: Article[] | undefined;
    if (sample && params.get("includeSample") === "1" && toMatch(query.q)) {
      found = await localNews(query).then((answer) => answer.articles).catch(() => undefined);
    } else found = (await archive?.find(query))?.articles;
    yield { found: found ? shown(found, site, removals) : null, since };
    // Let other requests in between.
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function limit(rate: RateLimiter, req: IncomingMessage): void {
  const wait = rate.hit(clientAddress(req));
  if (wait > 0) throw new NewsError("rate_limited", "That is a lot of searches in a minute.", wait);
}

/** Fixed dates and publisher filters refer to local data only. Never silently
 * replace a historical query with the last day of upstream news. */
async function localNews(query: SearchQuery): Promise<NewsResponse> {
  if (query.range && bounds(query.range).to <= Date.now() - retentionDays * DAY) {
    throw new NewsError("bad_request", `The archive keeps the last ${retentionDays} days. Choose a more recent date.`);
  }
  if (sampleArchive) {
    const data = await sampleArchive.search({ q: query.q, timespan: query.range ? "7d" : query.timespan, country: query.country });
    const range = query.range && bounds(query.range);
    const articles = data.articles.filter((a) =>
      (!range || (a.seenAt !== null && a.seenAt >= range.from && a.seenAt < range.to)) &&
      (!query.language || a.language.toLowerCase() === query.language.toLowerCase()) &&
      (!query.domain || a.domain === query.domain || a.domain.endsWith(`.${query.domain}`)));
    return { ...data, articles: shown(articles, site, removals), archiveOnly: true, pending: false };
  }
  if (!archive) throw new NewsError("bad_request", "This search requires the news archive, which is disabled.");
  const answer = await combine(query, undefined);
  if (!answer) throw new NewsError("upstream_busy", "The archive is still loading.", 10);
  return { ...answer, pending: false, archiveOnly: true };
}

/** What to answer a search with, if anything is known yet. */
async function combine(query: SearchQuery, full: NewsResponse | undefined): Promise<NewsResponse | undefined> {
  const all = await joined(query, full);
  return all && { ...all, articles: shown(all.articles, site, removals) };
}

/** Join GDELT's results, if there are any yet, with the server's own headline matches. */
async function joined(query: SearchQuery, full: NewsResponse | undefined): Promise<NewsResponse | undefined> {
  const quick = await archive?.find(query);
  if (!quick) return full;
  const base: NewsResponse = full ?? {
    query: { q: query.q, timespan: query.timespan, country: query.country?.name ?? null },
    fetchedAt: quick.updatedAt,
    stale: false,
    sample: false,
    translates: translator !== null,
    pending: !quick.webNgrams?.covered,
    capped: false,
    coveredFrom: null,
    articles: [],
  };
  // GDELT's results come without summaries.
  const summaries = new Map(quick.articles.map((a) => [a.url, a.summary]));
  const urls = new Set(base.articles.map((a) => a.url));
  const titleKey = (a: Article) => `${a.domain} ${a.title.toLowerCase()}`;
  const titles = new Set(base.articles.map(titleKey));
  const extra = quick.articles.filter((a) => !urls.has(a.url) && !titles.has(titleKey(a)));
  // GDELT gives its best matches, not its newest, so a capped answer may miss any hour.
  const complete = full !== undefined && !full.capped && !full.stale;
  const start = query.range ? bounds(query.range).from : Date.now() - TIMESPANS[query.timespan].ms;
  const reached = quick.capped ? (quick.articles.at(-1)?.seenAt ?? 0) : quick.coveredFrom;
  return {
    ...base,
    ...(quick.webNgrams && { webNgrams: quick.webNgrams }),
    fetchedAt: Math.max(base.fetchedAt, quick.updatedAt),
    capped: base.capped || quick.capped,
    coveredFrom: !complete && reached > start + HOUR ? reached : null,
    articles: [...base.articles.filter((a) => a.seenAt === null || a.seenAt >= start).map((a) => (a.summary ? a : { ...a, summary: summaries.get(a.url) ?? "" })), ...extra],
  };
}

/**
 * Send the headlines of a search already made, in English, as they are ready,
 * or the summaries of a few of its articles, given by `url`. Only what GDELT
 * supplied is translated, never text from the request.
 */
async function translations(req: IncomingMessage, res: ServerResponse, params: URLSearchParams) {
  limit(quickLimiter, req);
  const query = parseQuery(params);
  if (!translator) throw new NewsError("not_found", "There is nothing to translate.");
  const news = archiveOnly(query) ? await localNews(query) : await combine(query, gdelt.last(query));
  if (!news) throw new NewsError("not_found", "There is nothing to translate.");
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
  const filters = searchFilters(params);
  if (typeof filters === "string") throw new NewsError("bad_request", filters);
  if (filters.range && filters.range.to > utcDay(Date.now())) throw new NewsError("bad_request", "Choose an end date no later than today (UTC).");
  if (archiveOnly(filters) && !toMatch(q)) throw new NewsError("bad_request", "This archive search needs words or phrases without GDELT operators.");
  return { q, timespan, country, ...filters };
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
    server.close(() => {
      service?.close();
      process.exit(0);
    });
    server.closeAllConnections();
  });
}
