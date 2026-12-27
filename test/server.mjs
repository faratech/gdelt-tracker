// Exercise the built HTTP server, SQLite reader and ingestion workers offline.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { Editions } from "../src/server/desk/editions.ts";
import { sampleReport } from "./deskFixtures.ts";
import { Store, QUARTER } from "../src/server/store.ts";
import { idOf } from "../src/shared/links.ts";
import { utcDay } from "../src/shared/search.ts";
import { DAY, HOUR, MINUTE } from "../src/shared/time.ts";

async function start(t, env) {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "dist/server.js"], {
    env: { PATH: process.env.PATH, PORT: "0", HOST: "127.0.0.1", GDELT_API_BASE: "http://127.0.0.1:1", TRANSLATE: "0", GDELT_THEMES: "0", GDELT_RSS: "0", ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exited;
  });
  const line = await Promise.race([once(child.stdout, "data").then(([text]) => String(text)), exited.then(() => "")]);
  const port = /localhost:(\d+)/.exec(line)?.[1];
  assert.ok(port, "server started");
  return (path, options) => fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(8000), ...options });
}

const source = (n, domain = "press.example", country = "France") => ({
  url: `https://${domain}/report/${n}`, domain, country, language: "English", image: "https://img.example/pic.jpg",
  summary: "Detailed news about the harbour. ".repeat(12), title: "Harbour flood disrupts ferry services",
});

const summary = { method: "POST", headers: { "X-GDELT-Request": "summary" } };

test("each HTML response provides a fresh script nonce for the reverse proxy", async (t) => {
  const get = await start(t, { GDELT_FIXTURE: "1", PUBLIC_SITE: "1", TRUST_PROXY: "1" });
  assert.equal((await get("/api/top/live")).status, 204);
  const top = await get("/api/top");
  assert.equal(top.headers.has("content-security-policy"), false);
  const article = (await top.json()).stories[0][0];
  const nonces = new Set();
  for (const path of ["/", "/", `/story/${idOf(article.url)}`, "/day"]) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    const policy = response.headers.get("content-security-policy");
    assert.match(policy, /default-src 'self'/);
    assert.match(policy, /img-src 'self' data:;/);
    assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
    const nonce = /script-src 'self' 'nonce-([A-Za-z0-9+/]{24})'/.exec(policy)?.[1];
    assert.ok(nonce, path);
    assert.equal(nonces.has(nonce), false, path);
    nonces.add(nonce);
    assert.ok(!(await response.text()).includes(nonce), "the static template has no inline scripts to authorize");
  }
});

test("the installable reader uses the configured brand, local icons and a revalidated worker", async (t) => {
  const get = await start(t, { GDELT_FIXTURE: "1", PUBLIC_SITE: "1", SITE_NAME: "City & Coast", SITE_URL: "https://paper.example" });
  assert.match((await get("/")).headers.get("link"), /<\/api\/top>; rel=preload; as=fetch; crossorigin/);
  for (const page of ["/?q=harbour", "/?section=saved", "/?section=business"]) {
    assert.equal((await get(page)).headers.has("link"), false);
  }
  const home = await (await get("/?q=harbour")).text();
  assert.match(home, /property="og:title" content="City &#38; Coast"/);
  assert.match(home, /property="og:image" content="https:\/\/paper\.example\/cover\.png"/);
  const cover = await get("/cover.png");
  assert.equal(cover.headers.get("content-type"), "image/png");
  const image = Buffer.from(await cover.arrayBuffer());
  assert.deepEqual([image.readUInt32BE(16), image.readUInt32BE(20)], [1200, 630]);
  const first = (await (await get("/api/top")).json()).stories[0][0];
  const detail = await (await get(`/story/${idOf(first.url)}`)).text();
  assert.match(detail, /property="og:image" content="https:\/\/paper\.example\/preview\//);
  assert.equal(detail.match(/property="og:image"/g).length, 1);
  assert.doesNotMatch(detail, /\/cover\.png/);
  const response = await get("/manifest.webmanifest");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^application\/manifest\+json/);
  const manifest = await response.json();
  assert.equal(manifest.name, "City & Coast");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.display, "standalone");
  assert.deepEqual(manifest.icons.map((icon) => icon.sizes), ["192x192", "512x512"]);
  for (const { src, sizes } of [...manifest.icons, { src: "/icon-180.png", sizes: "180x180" }]) {
    assert.match(src, /^\/icon-\d+\.png$/);
    const resource = await get(src);
    assert.equal(resource.headers.get("content-type"), "image/png");
    const bytes = Buffer.from(await resource.arrayBuffer());
    assert.equal(bytes.toString("ascii", 1, 4), "PNG");
    assert.equal(`${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`, sizes);
  }
  const worker = await get("/sw.js");
  assert.equal(worker.headers.get("cache-control"), "no-cache");
  assert.match(worker.headers.get("content-type"), /javascript/);
  assert.doesNotMatch(await worker.text(), /\{\{version\}\}/);
  const offline = await (await get("/offline.html")).text();
  assert.match(offline, /City &#38; Coast/);
  assert.doesNotMatch(offline, /\{\{\w+\}\}/);
});

test("historical queries, coverage, alerts and AI share the same publication-safe archive", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "gdelt-http-"));
  const now = Date.now();
  const yesterday = Math.floor(now / DAY) * DAY - DAY;
  const date = utcDay(yesterday);
  const startOfFile = yesterday + 12 * HOUR;
  const a = source(1), b = source(2, "city.press.example", "India"), hidden = source(3, "hidden.example");
  const store = new Store(join(folder, "news.db"));
  try {
    // Cover every time the updater will ask for, including a quarter boundary
    // during this test. No requests to GDELT are needed.
    store.setNote("outlets", gzipSync(""));
    for (let at = Math.floor(now / QUARTER) * QUARTER + QUARTER; at >= now - 2 * DAY - 2 * QUARTER; at -= QUARTER) {
      let entries = null;
      if (at === startOfFile) entries = [a, b, hidden, { ...source(4), title: "Harbour strike", language: "French" }];
      if (at === startOfFile + HOUR) entries = Array.from({ length: 2001 }, (_, i) => ({
        ...source(100 + i, "national.example"), title: `Storm bulletin number ${i}`, summary: "",
      }));
      if (at === startOfFile - HOUR) entries = [{ ...source(5), title: "Storm bulletin for ferry passengers", summary: "" }];
      store.add(at + MINUTE, entries);
      store.add(at + 2 * MINUTE, null);
    }
  } finally {
    store.close();
  }
  const removed = join(folder, "removed");
  await writeFile(removed, hidden.url + "\n");
  const calls = [];
  const model = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    calls.push({ body, token: req.headers.authorization });
    const content = JSON.stringify({ points: [{ text: "Ferries have stopped.", sources: [1, 2] }] });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  t.after(() => model.close());
  const get = await start(t, { ARCHIVE_DIR: folder, ARCHIVE_DAYS: "2", PUBLIC_SITE: "1", REMOVED_FILE: removed,
    SUMMARY_URL: `http://127.0.0.1:${model.address().port}/generate`, SUMMARY_MODEL: "test-model", SUMMARY_API_KEY: "test-secret" });
  t.after(() => rm(folder, { recursive: true, force: true }));

  assert.equal(await (await get("/healthz")).text(), "ok");
  const period = `from=${date}&to=${date}`;
  const q = `q=harbour&${period}&language=English&domain=press.example`;
  const results = await Promise.all(Array.from({ length: 6 }, () => get(`/api/news?${q}`).then((r) => r.json())));
  const first = results[0];
  for (const result of results) assert.deepEqual(result, first);
  assert.equal(first.archiveOnly, true);
  assert.equal(first.pending, false);
  assert.equal(first.articles.length, 2);
  assert.deepEqual(first.articles.map((item) => item.url), [a.url, b.url]);
  assert.equal(first.articles[0].image, null);
  assert.ok(first.articles[0].summary.length <= 150);
  const stats = await (await get(`/api/coverage?q=harbour&${period}`)).json();
  assert.equal(stats.reports, 3);
  assert.equal(stats.countries, 2);
  assert.equal(stats.outlets, 2);
  assert.equal(stats.languages, 2);
  assert.equal(stats.timeline.reduce((n, bin) => n + bin.reports, 0), 3);
  assert.deepEqual(stats.period, { from: yesterday, to: yesterday + DAY });
  assert.equal(stats.source, "archive");
  assert.doesNotMatch(JSON.stringify(stats), /hidden\.example/);
  const broad = await (await get(`/api/news?q=storm&${period}`)).json();
  assert.equal(broad.capped, true);
  assert.equal(broad.articles.length, 2000);
  const narrow = await (await get(`/api/news?q=storm&${period}&domain=press.example`)).json();
  assert.equal(narrow.articles.length, 1, "filter before limiting");
  assert.equal(narrow.capped, false);
  const saved = new URLSearchParams();
  saved.append("s", q + "&since=0");
  saved.append("s", q + "&country=India&since=0");
  saved.append("s", q + "&since=" + now);
  assert.deepEqual(await (await get(`/api/counts?${saved}`)).json(), { counts: [2, 1, 0] });
  assert.deepEqual((await (await get(`/api/topics?${saved}`)).json()).topics.map((topic) => topic.fresh), [2, 1, 0]);
  const expected = [[[a.domain, 1], [b.domain, 1]], [[b.domain, 1]], []];
  assert.deepEqual((await (await get(`/api/counts?byPublisher=1&${saved}`)).json()).byPublisher, expected);
  const topics = await (await get(`/api/topics?byPublisher=1&${saved}`)).json();
  assert.deepEqual(topics.byPublisher, expected);
  assert.deepEqual(topics.topics[0].stories[0].publishers, [a.domain, b.domain]);
  assert.doesNotMatch(JSON.stringify(topics), /hidden\.example/);
  for (const url of [
    "/api/news?q=storm&from=2026-02-31&to=2026-03-01",
    "/api/news?q=storm&from=2000-01-01&to=2000-01-01",
    "/api/news?q=storm&domain=invalid/", "/api/news?q=storm&language=bad%3Aname",
    `/api/news?q=theme:climate&${period}`, "/api/coverage?from=2001-01-01",
    "/api/coverage?q=harbour&section=sport", "/api/coverage?q=theme:climate",
  ]) assert.equal((await get(url)).status, 400, url);

  const status = await (await get("/api/status")).json();
  assert.equal(status.mode, "archive");
  assert.equal(status.retentionDays, 2);
  assert.equal(status.summaries, true);
  assert.equal(status.latestFile, startOfFile + HOUR + MINUTE);
  assert.ok(status.checkedAt > now - MINUTE && status.requests >= 10 && status.p95Ms >= 0);
  assert.doesNotMatch(JSON.stringify(status), /secret|harbour|\\.db|localhost|127\\.0\\.0\\.1/);
  const brief = `/api/summary?q=harbour&${period}`;
  assert.equal((await get(brief)).status, 405);
  assert.equal((await get(brief, { method: "POST" })).status, 400);
  assert.equal((await get(brief + "&source=" + idOf(hidden.url), summary)).status, 404);
  assert.equal(calls.length, 0);
  const ids = [idOf(a.url), idOf(b.url)];
  const url = brief + ids.map((id) => `&source=${id}`).join("");
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await (await get(url, summary)).json(), { points: [{ text: "Ferries have stopped.", sources: ids }] });
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].token, "Bearer test-secret");
  const prompt = JSON.parse(JSON.parse(calls[0].body).messages[1].content);
  assert.equal(prompt[0].excerpt, first.articles[0].summary);
  assert.doesNotMatch(calls[0].body, /https:|hidden\.example|test-secret/);
});

test("a search-only installation has no archive or model and never substitutes live news for history", async (t) => {
  const get = await start(t, { ARCHIVE: "0" });
  assert.equal((await get("/api/top/live")).status, 204);
  assert.equal((await get("/api/summary?story=test", summary)).status, 404);
  assert.equal((await get("/api/news?q=flood&language=English")).status, 400);
  assert.equal((await get("/api/coverage?q=flood")).status, 400);
  assert.equal((await get("/api/news?q=flood&quick=1")).status, 204);
  assert.equal((await get("/api/translations?q=flood&language=English")).status, 404);
  const status = await (await get("/api/status")).json();
  assert.equal(status.mode, "search");
  assert.equal(status.summaries, false);
  assert.equal(status.retentionDays, 0);
});

test("the public news desk serves escaped, linkable reports without inferring from GET requests", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "gdelt-desk-http-"));
  const now = Date.now();
  const store = new Store(join(folder, "news.db"));
  try {
    store.setNote("outlets", gzipSync(""));
    for (let at = Math.floor(now / QUARTER) * QUARTER + QUARTER; at >= now - DAY - 2 * QUARTER; at -= QUARTER) {
      store.add(at + MINUTE, null);
      store.add(at + 2 * MINUTE, null);
    }
  } finally {
    store.close();
  }
  const editions = new Editions(join(folder, "reports.db"));
  const report = sampleReport("abcd123");
  report.headline = 'Ferry returns <script>void(0)</script> & "more"';
  report.sources[0].title = 'A "quote" <img src=x onerror=alert(1)>';
  report.happened[1].text = "An untrusted <script>fragment</script> inside a paragraph.";
  report.version = 2;
  report.subjects = ["business"];
  report.updatedAt = report.checkedAt = now;
  report.updates = [{ at: now, text: "Repairs have been approved.", sources: report.sources.slice(0, 1) }];
  editions.save({ report, fingerprints: {}, key: "records" });
  editions.close();
  const get = await start(t, {
    ARCHIVE_DIR: folder, ARCHIVE_DAYS: "1", SITE_URL: "https://example.org", PUBLIC_SITE: "1", SUMMARY_MODE: "openrouter",
    OPENROUTER_API_KEY: "test-only-do-not-forward", NEWS_DESK: "1", NEWS_DESK_PER_HOUR: "0",
  });
  t.after(() => rm(folder, { recursive: true, force: true }));
  const serviceStatus = await (await get("/api/status")).json();
  assert.equal(serviceStatus.newsDesk, true);
  const { top, published, checking, queued, waiting } = serviceStatus.newsDeskCoverage;
  assert.equal(top, published + checking + queued + waiting);
  assert.doesNotMatch(JSON.stringify(serviceStatus), /test-only-do-not-forward|remaining|free_model_daily_requests/);
  const page = await get("/reports/abcd123/old-slug");
  assert.match(page.headers.get("content-security-policy"), /script-src 'self' 'nonce-/);
  assert.equal(page.status, 200);
  const body = await page.text();
  assert.match(body, /rel="canonical" href="https:\/\/example.org\/reports\/abcd123\//);
  assert.match(body, /What happened/);
  assert.match(body, /Why it matters/);
  assert.match(body, /What’s next/);
  assert.match(body, /What changed/);
  assert.match(body, /aria-label="outlet1\.example — A [^"]+">outlet1\.example<\/a>/);
  assert.match(body, /Full article/);
  assert.match(body, /&#60;script&#62;fragment/);
  assert.doesNotMatch(body, /<img src=x|<script>void|test-only-do-not-forward|fingerprints|\{\{\w+\}\}/);
  const home = await (await get("/reports")).text();
  assert.match(home, /href="\/reports\/abcd123\//);
  assert.doesNotMatch(home, /<script>void/);
  assert.match(home, /check the entire revised article again before publishing/);
  assert.doesNotMatch(home, /article_revision|publication_check|approved the museum|corrections":/);
  assert.match(home, /action="\/reports"/);
  assert.match(home, /href="\/reports\?view=latest"/);
  assert.match(home, /href="\/reports\?section=technology"/);
  const latest = await (await get("/reports?view=latest")).text();
  assert.match(latest, /<h1>Latest articles<\/h1>/);
  assert.match(latest, /rel="canonical" href="https:\/\/example.org\/reports\?view=latest"/);
  const filed = await (await get("/reports?section=business")).text();
  assert.match(filed, /<h1>Business<\/h1>/);
  assert.match(filed, /name="section" value="business"/);
  assert.match(filed, /href="\/reports.xml\?section=business"/);
  assert.match(filed, /href="\/reports\/abcd123\//);
  const hit = await (await get("/reports?section=business&q=untrusted")).text();
  assert.match(hit, /name="robots" content="noindex"/);
  assert.match(hit, /value="untrusted"/);
  assert.match(hit, /&#60;script&#62;fragment/);
  assert.match(hit, /href="\/\?q=untrusted"/);
  assert.doesNotMatch(hit, /<script>fragment/);
  const query = '"><script>alert(7)</script>';
  const escaped = await (await get("/reports?q=" + encodeURIComponent(query))).text();
  assert.doesNotMatch(escaped, /<script>alert/);
  assert.match(escaped, /&#34;&#62;&#60;script&#62;/);
  for (const key of ["section=health", "q=outlet1", "q=onerror", "q=approved"]) {
    const missing = await (await get("/reports?" + key)).text();
    assert.doesNotMatch(missing, /href="\/reports\/abcd123\//);
    assert.match(missing, /No published articles/);
  }
  assert.equal((await get("/reports?before=oops")).status, 400);
  assert.equal((await get("/reports?section=__proto__")).status, 400);
  assert.equal((await get("/reports?section=politics", { method: "HEAD" })).status, 200);
  assert.match(await (await get("/reports.xml?section=business")).text(), /<guid>https:\/\/example.org\/reports\/abcd123\//);
  assert.doesNotMatch(await (await get("/reports.xml?section=politics")).text(), /<item>/);
  const rss = await (await get("/reports.xml")).text();
  assert.match(rss, /<guid>https:\/\/example.org\/reports\/abcd123\//);
  assert.doesNotMatch(rss, /<script>void/);
  assert.match(await (await get("/sitemap.xml")).text(), /<loc>https:\/\/example.org\/reports\/abcd123\//);
  const api = "/api/report?story=abcd123";
  assert.deepEqual(await (await get(api)).json(), { report });
  assert.deepEqual(await (await get(api + "&since=" + now)).json(), { current: true });
  assert.deepEqual(await (await get("/api/report?story=unused")).json(), { report: null });
  assert.equal((await get(api, { method: "POST" })).status, 400);
  assert.equal((await get(api, { ...summary, headers: { ...summary.headers, "sec-fetch-site": "cross-site" } })).status, 400);
  assert.equal((await get("/api/report?story=https://example.org")).status, 400);
  assert.equal((await get("/api/report?story=missing", summary)).status, 404);
  assert.equal((await get("/reports/missing")).status, 404);
  assert.equal((await get("/desk.html")).status, 404);

  // Only a revision is pushed. A visible tab gets an immediate snapshot
  // even when it missed a correction made by a different process.
  const initial = await (await get("/api/top")).json();
  assert.match(initial.live, /^\d+-\d+$/);
  assert.equal((await get("/api/top/live", { method: "HEAD" })).status, 204);
  const stream = await get("/api/top/live");
  assert.match(stream.headers.get("content-type"), /text\/event-stream/);
  assert.match(stream.headers.get("cache-control"), /no-store/);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  const event = async () => {
    let text = "";
    while (!text.includes("\n\n")) {
      const chunk = await reader.read();
      assert.ok(!chunk.done);
      text += chunk.value;
    }
    assert.match(text, /^(?:retry: \d+\n)?data: \d+-\d+\n\n$/);
    return /data: (\S+)/.exec(text)[1];
  };
  try {
    assert.equal(await event(), initial.live);
    const operator = new Editions(join(folder, "reports.db"));
    try {
      const updated = { ...report, updatedAt: Date.now(), version: report.version + 1, headline: "Corrected ferry timetable" };
      assert.ok(operator.save({ report: updated, fingerprints: {}, key: "records" }, report.updatedAt));
    } finally {
      operator.close();
    }
    const current = await event();
    assert.notEqual(current, initial.live);
    assert.equal((await (await get("/api/top?section=business")).json()).live, current);
  } finally {
    await reader.cancel();
  }
});
