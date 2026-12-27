import { coverage, pace } from "../src/shared/coverage.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { editionUpdates, newArticles, reconcileNews, RESULT_LIMIT, searchChanges, topChanges } from "../src/client/live.ts";
import { newestSeen } from "../src/client/loader.ts";
import { Archive } from "../src/server/archive.ts";
import { cited, configuredBriefing } from "../src/server/briefing.ts";
import { briefingSources } from "../src/shared/briefing.ts";
import { idOf } from "../src/shared/links.ts";
import { Metrics } from "../src/server/metrics.ts";
import { RateLimiter } from "../src/server/rateLimit.ts";
import { Reader } from "../src/server/reader.ts";
import { Store } from "../src/server/store.ts";
import { newsDirectory } from "../src/server/storage.ts";
import { paramsFromQuery, queryFromParams, queryKey } from "../src/shared/query.ts";
import { buildKeywords, searchFilters } from "../src/shared/search.ts";
import { groupStories, toStory } from "../src/shared/stories.ts";
import { DAY, HOUR, MINUTE } from "../src/shared/time.ts";
import type { Article, NewsResponse } from "../src/shared/types.ts";

const now = Date.UTC(2026, 10, 11, 0, 10);
const report = (n: number, data: Partial<Article> = {}): Article => ({
  title: `Harbour flood report ${n}`, domain: "press.example", url: `https://press.example/${n}`, image: null,
  country: "Canada", language: "English", summary: "", seenAt: now - n, relevance: 0, ...data,
});
const news = (articles: Article[], pending = false): NewsResponse => ({
  articles, query: { q: "flood", timespan: "1h", country: null }, fetchedAt: now, sample: false,
  pending, stale: false, capped: false, coveredFrom: null, translates: false,
});

describe("live coverage", () => {
  it("expires rolling reports, preserves still-current full text and accepts corrections", () => {
    const before = news([report(1), report(2), report(HOUR), report(HOUR + 1)]);
    const latest = news([report(1, { title: "Corrected report" }), report(3), report(3)], true);
    const combined = reconcileNews(before, latest, "1h", now);
    assert.deepEqual(combined.articles, [...latest.articles.slice(0, 2), report(2), report(HOUR)]);
    assert.equal(reconcileNews(before, latest, "1h", now + 1).articles.length, 3);
    assert.equal(reconcileNews(before, news([]), "1h", now).articles.length, 0);
    assert.equal(newArticles(before.articles, [report(20, { title: report(1).title, domain: "second.example" })]).length, 1);
  });

  it("stays bounded after repeated appends and retains the most recent articles", () => {
    let result = news([]);
    for (let i = 9; i >= 0; i--) {
      result = reconcileNews(result, news(Array.from({ length: 500 }, (_, j) => report(i * 500 + j)), true), "1h", now);
    }
    assert.equal(result.articles.length, RESULT_LIMIT);
    assert.equal(result.capped, true);
    assert.deepEqual(result.articles.at(-1), report(RESULT_LIMIT - 1));
  });

  it("notifies readers about both newly listed and growing stories", () => {
    const a = report(1);
    assert.equal(topChanges([a], [[a]]), "");
    assert.equal(topChanges([a], [[a, report(2)]]), "Show 1 updated story");
    assert.equal(topChanges([a], [[a, report(2)], [report(3)]]), "Show 1 new story and 1 updated story");
    assert.equal(topChanges([a], []), "Update results for this period");
  });

  it("offers corrections and replacements without treating a reorder as new coverage", () => {
    const a = report(1), b = report(2);
    assert.equal(searchChanges([a, b], [b, { ...a, relevance: 2 }]), "");
    assert.equal(searchChanges([a], [{ ...a, title: "Revised title" }]), "Show updated articles");
    assert.equal(searchChanges([a], [{ ...a, url: "https://press.example/new" }]), "Show updated articles");
    assert.equal(searchChanges([a], [a, b]), "Show 1 new article");
    assert.equal(topChanges([a], [[{ ...a, summary: "Updated account" }]]), "Show 1 updated story");
  });

  it("shows recent coverage in time order and folds arrivals into one row per story", () => {
    const [a, b, c] = [report(10), report(11), report(1)] as const;
    const before = { hours: 12, sample: false, fetchedAt: now - 1, stories: [[a, b], [c]] };
    const initial = editionUpdates(before);
    assert.deepEqual(initial.map((r) => [r.title, r.pending]), [[c.title, false], [a.title, false]]);
    const latest = { ...before, fetchedAt: now, stories: [[report(2), report(3), a, b], [c], [report(0)]] };
    const rows = editionUpdates(latest, before);
    assert.deepEqual(rows.map((r) => [r.id, r.kind, r.count, r.pending]), [
      [idOf(report(0).url), "new", 1, true], [idOf(b.url), "more", 2, true], [idOf(c.url), "recent", 1, false],
    ]);
    assert.equal(rows[1]!.title, report(2).title);
    assert.equal(editionUpdates(latest, latest).some((r) => r.pending), false);
    assert.equal(editionUpdates({ ...before, stories: [[c], [a, b]] }, before).some((r) => r.pending), false);
  });

  it("separates arrival on the feed from source time and retains it on the next refresh", () => {
    const story = report(7 * HOUR);
    const early = report(5 * HOUR);
    const before = { stories: [[story]], hours: 12, fetchedAt: now - MINUTE, sample: false };
    const next = { ...before, stories: [[early, story]], fetchedAt: now };
    const arrived = editionUpdates(next, before);
    assert.equal(arrived[0]!.at, early.seenAt);
    assert.equal(arrived[0]!.addedAt, now);
    const latest = { ...next, stories: [...next.stories, [report(6 * HOUR)]], fetchedAt: now + MINUTE };
    const visible = editionUpdates(latest, before, undefined, arrived);
    assert.deepEqual(visible.map((row) => row.addedAt), [now + MINUTE, now], "a different story arrived later despite having an older source");
    const another = { ...latest, stories: [[report(0), early, story]], fetchedAt: now + 2 * MINUTE };
    const more = editionUpdates(another, before, undefined, visible);
    assert.equal(more[0]!.addedAt, another.fetchedAt);
    assert.equal(more[0]!.count, 2);
    assert.equal(editionUpdates(another)[0]!.addedAt, undefined);
  });

  it("recognizes corrected text, permanent addresses, desk revisions and newly reported facts", () => {
    const a = report(10);
    const key = idOf(a.url);
    const current = { hours: 12, sample: false, fetchedAt: now, stories: [[a]], storyIds: { [key]: "river12" } };
    const changed = editionUpdates({ ...current, stories: [[{ ...a, title: "Revised ferry schedule" }]] }, current);
    assert.deepEqual([changed[0]!.kind, changed[0]!.title], ["revised", "Revised ferry schedule"]);
    const preview = { id: "river12", version: 1, headline: "Ferries resume", lead: "The service reopened.", updatedAt: now - 5, sourceCount: 2 };
    const published = { ...current, previews: { [key]: preview } };
    assert.equal(editionUpdates(published, current)[0]!.kind, "published");
    const updated = { ...published, previews: { [key]: { ...preview, version: 2, updatedAt: now } } };
    assert.equal(editionUpdates(updated, published)[0]!.kind, "rewritten");
    const newer = report(1);
    const arrived = { ...published, stories: [[newer, a]] };
    assert.equal(editionUpdates(arrived, current)[0]!.kind, "more", "coverage after an unseen article takes priority");
    const row = editionUpdates(arrived, published)[0]!;
    assert.deepEqual([row.id, row.kind, row.report, row.pending], ["river12", "more", undefined, true]);
    const swapped = { ...published, stories: [[newer]], storyIds: { [idOf(newer.url)]: "river12" }, previews: { [idOf(newer.url)]: preview } };
    assert.equal(editionUpdates(swapped, published)[0]!.kind, "more");
    const highlight = { section: "world" as const, story: key, preview, title: a.title, seenAt: a.seenAt, outlets: 2 };
    assert.equal(editionUpdates({ ...updated, highlights: [highlight] }, published).length, 1);
  });

  it("only advances a country watchlist to the newest report in that country", () => {
    const stories = [toStory([report(1), report(10, { country: "Japan" })]), toStory([report(2)])];
    assert.equal(newestSeen({ stories, country: null }), now - 1);
    assert.equal(newestSeen({ stories, country: "Japan" }), now - 10);
    assert.equal(newestSeen({ stories, country: "India" }), 0);
  });
});

describe("optional AI summaries", () => {
  it("defaults to off and checks provider configuration before serving", () => {
    assert.equal(configuredBriefing({}), null);
    assert.throws(() => configuredBriefing({ SUMMARY_URL: "http://localhost:9100" }));
    assert.throws(() => configuredBriefing({ SUMMARY_URL: "http://remote.example/model", SUMMARY_MODEL: "local" }));
    assert.ok(configuredBriefing({ SUMMARY_URL: "http://127.0.0.1:9100", SUMMARY_MODEL: "local" }));
  });

  it("requires a loopback host for direct local inference", () => {
    const config = { SUMMARY_MODEL: "test", SUMMARY_MODE: "extractive" };
    assert.throws(() => configuredBriefing({ ...config, SUMMARY_URL: "https://external.example/api" }));
    assert.equal(configuredBriefing({ ...config, SUMMARY_URL: "http://127.0.0.1:8198" })?.local, true);
    assert.equal(configuredBriefing({ SUMMARY_MODEL: "test", SUMMARY_URL: "https://external.example/api" })?.local, false);
  });

  it("chooses the lead and distinct texts and publishers ahead of headline-only copies", () => {
    const lead = report(1, { title: "Harbour closes", summary: "The harbour is closed until further notice, an official said." });
    const wire = report(2, { domain: "copy.example", summary: lead.summary });
    const same = report(3, { domain: "repeat.example", title: "Harbour closes!" });
    const other = report(4, { domain: "paper.example", summary: "A ferry was diverted." });
    const first = report(5, { domain: "daily.example" });
    assert.deepEqual(briefingSources(lead, [first, wire, same, other, report(6), lead]), [lead, other, first]);
  });

  it("gives complete passages priority over clipped excerpts and outlet boilerplate", () => {
    const lead = report(1, { title: "Flooding closes roads" });
    const cut = report(2, { domain: "partial.test", title: "Roads are closed", summary: "Residents have been asked to stay…" });
    const ad = report(3, { domain: "promo.test", title: "Road closures", summary: "Follow along as new details emerge." });
    const full = report(4, { domain: "news.test", title: "City hall reports flooding", summary: "Buses have been rerouted through the city." });
    assert.deepEqual(briefingSources(lead, [cut, ad, full]), [lead, full, cut, ad]);
  });

  it("accepts only non-empty statements fully attributed to supplied reports", () => {
    const a = report(1), b = report(2);
    const read = (sources: unknown, text = "A flood.") => cited(JSON.stringify({ points: [{ text, sources }] }), [a, b]);
    assert.deepEqual(read([2, 1]).points[0]?.sources, [idOf(b.url), idOf(a.url)]);
    for (const sources of [[], [0], [3], [2.5], ["1"], [1, 10], null]) assert.throws(() => read(sources));
    assert.throws(() => read([1], "  "));
    assert.throws(() => cited('{"points":[]}', [a]));
  });
});

it("retains a bounded latency sample and counts 5xx responses separately", () => {
  const metrics = new Metrics();
  assert.equal(metrics.snapshot().p95Ms, null);
  for (let i = 0; i < 600; i++) metrics.record(1000, 400);
  for (let i = 0; i < 512; i++) metrics.record(20, i === 0 ? 503 : 200);
  const status = metrics.snapshot();
  assert.deepEqual([status.p95Ms, status.errors, status.requests], [20, 1, 1112]);
});

it("bounds rate limiter storage without resetting unexpired windows", () => {
  let clock = 0;
  const limiter = new RateLimiter(1, MINUTE, () => clock, 2);
  assert.equal(limiter.hit("a"), 0);
  clock = 5000;
  assert.equal(limiter.hit("b"), 0);
  assert.equal(limiter.hit("c"), 55);
  assert.equal(limiter.hit("b"), 60);
  clock = MINUTE;
  assert.equal(limiter.hit("a"), 0);
  assert.equal(limiter.hit("b"), 5);
  clock += 5000;
  assert.equal(limiter.hit("c"), 0);
  assert.equal(limiter.hit("a"), 55);
});

describe("archive filters", () => {
  it("shares worker searches, bounds its queue and invalidates hits at quarter-hour and archive changes", async () => {
    const folder = mkdtempSync(join(tmpdir(), "gdelt-reader-"));
    const file = join(folder, "news.db");
    const store = new Store(file);
    const reader = new Reader(file, () => assert.fail("reader reported damage"));
    try {
      const at = Date.UTC(2026, 10, 11);
      store.add(at - HOUR + MINUTE, [report(1)]);
      const progress = { updatedAt: at, coveredFrom: at - DAY, added: true };
      const query = { q: "flood", timespan: "1h" as const, country: null };
      const awaiting = reader.find(query, progress, at);
      assert.equal(reader.find({ ...query, q: "FLOOD" }, progress, at), awaiting);
      const first = await awaiting;
      assert.equal(first?.articles.length, 1);
      assert.equal(await reader.find(query, progress, at), first);
      assert.equal((await reader.find(query, progress, at + 1))?.articles.length, 0);
      store.add(at + MINUTE, [report(2)]);
      const advanced = { ...progress, updatedAt: at + 2 * MINUTE };
      const newer = await reader.find(query, advanced, advanced.updatedAt);
      assert.deepEqual(newer?.articles.map((a) => a.url), [report(2).url]);
      const requests = Array.from({ length: 32 }, (_, i) => reader.find({ ...query, q: `number${i}` }, advanced, at));
      assert.throws(() => reader.find({ ...query, q: "extra" }, advanced, at), /archive is busy/);
      assert.equal(reader.find({ ...query, q: "number0" }, advanced, at), requests[0]);
      await Promise.all(requests);
    } finally {
      reader.close();
      store.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("queries an older v2 index in place before new publisher tags cover the requested dates", () => {
    const folder = mkdtempSync(join(tmpdir(), "gdelt-archive-upgrade-"));
    const file = join(folder, "news.db");
    try {
      const old = new Store(file);
      old.add(now - HOUR, [report(1)]);
      old.close();
      const legacy = new DatabaseSync(file);
      legacy.exec("DELETE FROM notes WHERE name = 'tags-after'; DELETE FROM words; INSERT INTO words(rowid,title,summary,place) SELECT id,title,summary,'ca' FROM articles");
      legacy.close();
      const store = new Store(file);
      try {
        store.add(now, [report(2)]);
        const reader = new Store(file, false, true);
        try {
          const archive = new Archive(reader, () => now);
          archive.update({ updatedAt: now, added: true, coveredFrom: now - DAY });
          const query = { q: "flood", timespan: "24h" as const, domain: "press.example", language: "English", country: null };
          assert.deepEqual(archive.search(query)?.articles.map((a) => a.url), [report(2).url, report(1).url]);
        } finally {
          reader.close();
        }
      } finally {
        store.close();
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
  it("keeps a shareable, distinct address for a date and domain", () => {
    const query = queryFromParams(new URLSearchParams("q=flood&from=2026-11-10&to=2026-11-10&domain=WWW.Press.Example&language=English"));
    assert.equal(query.domain, "press.example");
    assert.deepEqual(queryFromParams(paramsFromQuery(query)), query);
    assert.notEqual(queryKey(query), queryKey({ ...query, domain: "another.example" }));
    for (const bad of ["from=2026-02-29&to=2026-03-01", "to=2026-03-01", "from=2026-03-02&to=2026-03-01", "domain=%.example", "language=42"]) {
      assert.equal(typeof searchFilters(new URLSearchParams(bad)), "string");
    }
    assert.equal(buildKeywords("rain", "high tide", "wind storm", "snow ice"), 'rain "high tide" (wind OR storm) -snow -ice');
  });

  it("filters in SQLite before applying limits and preserves distinct outlets", () => {
    const store = new Store(":memory:");
    try {
      const archive = new Archive(store, () => now);
      const start = Date.UTC(2026, 10, 10);
      store.add(start - MINUTE * 14, [report(1)]);
      store.add(start + MINUTE, [report(2), report(3, { domain: "city.press.example", title: report(2).title })]);
      store.add(start + DAY - 14 * MINUTE, [report(4, { language: "French" }), report(5, { domain: "badpress.example" })]);
      store.add(start + DAY + MINUTE, [report(6)]);
      archive.update({ updatedAt: now, coveredFrom: now - 7 * DAY, added: true });
      const query = { q: "flood", timespan: "1h" as const, country: null, domain: "press.example", language: "english", range: { from: "2026-11-10", to: "2026-11-10" } };
      assert.deepEqual(archive.search(query)?.articles.map((a) => a.url), [report(2).url, report(3).url]);
      assert.equal(store.latestFile(), start + DAY + MINUTE);
    } finally {
      store.close();
    }
  });
});

it("groups equivalent translated headlines without replacing original text or URLs", () => {
  const en = report(1, { title: "Earthquake shakes central Tokyo buildings" });
  const fr = report(2, { title: "Séisme au centre de Tokyo", language: "French" });
  assert.equal(groupStories([en, fr]).length, 2);
  const groups = groupStories([en, fr], new Map([[fr.url, en.title]]));
  assert.equal(groups.length, 1);
  assert.equal(groups[0]?.articles[1], fr);
});

it("copies the legacy story database with committed WAL data only once", async () => {
  const root = mkdtempSync(join(tmpdir(), "gdelt-copy-"));
  const db = new DatabaseSync(join(root, "stories.db"));
  const env = { XDG_DATA_HOME: root };
  try {
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE example(value); INSERT INTO example VALUES(1)");
    const [target, concurrent] = await Promise.all([newsDirectory(env, root), newsDirectory(env, root)]);
    assert.equal(concurrent, target);
    db.exec("INSERT INTO example VALUES(2)");
    await newsDirectory(env, root);
    const copy = new DatabaseSync(join(target, "stories.db"));
    assert.equal(copy.prepare("SELECT * FROM example").all().length, 1);
    assert.equal(db.prepare("SELECT * FROM example").all().length, 2);
    copy.close();
    assert.equal(await newsDirectory({ ARCHIVE_DIR: root }, root), root);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

describe("coverage measures", () => {
  it("counts a URL only once and separates unknown geography and time", () => {
    const a = report(1, { title: "Flood hits New York as NATO meets" });
    const b = report(2, { title: "Mayor of New York warns about flood", domain: "city.example", seenAt: now - HOUR, language: "French" });
    const c = report(3, { country: "", seenAt: null });
    const result = coverage([a, b, c, a], { from: now - 2 * HOUR, to: now });
    assert.deepEqual([result.reports, result.outlets, result.countries, result.unplaced, result.undated], [3, 2, 1, 1, 1]);
    assert.equal(result.timeline.reduce((sum, bin) => sum + bin.reports, 0), 2);
    assert.equal(result.byCountry[0]?.languages, 2);
    assert.equal(result.byPublisher[0]?.reports, 2);
    assert.equal(result.byCountry[0]?.first, b.seenAt);
    assert.ok(result.entities.some((v) => v.name === "New York" && v.outlets === 2));
  });

  it("signals a surge only for new, geographically varied publishers and more than one headline", () => {
    const articles = ["France", "Japan", "Canada"].map((country, i) => report(i + 1, { country, domain: `site${i}.example` }));
    assert.equal(pace(articles, now).breaking, true);
    assert.equal(pace(articles.map((a) => ({ ...a, title: "One shared headline" })), now).breaking, false);
    assert.equal(pace(articles.map((a) => ({ ...a, country: "France" })), now).breaking, false);
    assert.equal(pace([...articles, report(8, { domain: "site1.example", seenAt: now - 2 * HOUR })], now).breaking, false);
  });
});
