import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { catalogFilter, catalogPath, type CatalogFilter } from "../src/server/desk/catalog.ts";
import { Editions } from "../src/server/desk/editions.ts";
import { NewsDesk } from "../src/server/desk/newsroom.ts";
import { at, sampleReport } from "./deskFixtures.ts";

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "gdelt-catalog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "reports.db");
}

function archive(t: TestContext, db = ":memory:") {
  const editions = new Editions(db);
  t.after(() => editions.close());
  const hidden = new Set<string>();
  const desk = new NewsDesk({
    editions, allowed: ({ domain }) => !hidden.has(domain),
    read: async () => assert.fail("Browsing may not fetch a source"),
    write: async () => assert.fail("Browsing may not schedule inference"),
  });
  const ids = (filter: CatalogFilter = {}) => desk.browse(filter, 100).reports.map((r) => r.id);
  return { editions, desk, hidden, ids };
}

describe("original article archive", () => {
  it("reads old editions once and searches only their current headline, deck and body", (t) => {
    const db = folder(t);
    const old = new DatabaseSync(db);
    old.exec("CREATE TABLE editions(id TEXT PRIMARY KEY,updated INTEGER,checked INTEGER,selection TEXT,fingerprints TEXT,report TEXT)");
    const r = sampleReport();
    r.headline = "São Paulo rebuilds a waterfront crossing";
    r.summary = { text: "A commuter route is changing in Brazil.", sources: [r.sources[0]!.id] };
    r.background = [{ text: "The first landing was near a railway depot.", sources: [r.sources[0]!.id] }];
    r.sources[0]!.title = "Publisheronly terms";
    r.updates = [{ at, text: "Superseded wording", sources: r.sources }];
    old.prepare("INSERT INTO editions VALUES(?,?,?,?,?,?)").run(r.id, at, at, "unpublishedkey", "{}", JSON.stringify(r));
    old.close();
    const { ids, editions } = archive(t, db);
    assert.deepEqual(ids({ q: "sao Paulo" }), [r.id]);
    assert.deepEqual(ids({ q: "Brazil" }), [r.id]);
    assert.deepEqual(ids({ q: "“railway depot”" }), [r.id]);
    assert.deepEqual(ids({ q: "depot BRAZIL" }), [r.id]);
    assert.deepEqual(ids({ q: '"depot railway"' }), []);
    for (const q of ["publisheronly", "unpublishedkey", "superseded", "outlet1", '" OR (x *', "…", "東京"]) {
      assert.deepEqual(ids({ q }), []);
    }
    const revised = { ...r, headline: "A new terminal in 東京", updatedAt: at + 1, version: 2, subjects: ["business" as const] };
    editions.save({ report: revised, key: "a", fingerprints: {} });
    assert.deepEqual(ids({ q: "sao" }), []);
    assert.deepEqual(ids({ q: "東京", section: "business" }), [r.id]);
    assert.deepEqual(ids({ q: "東京", section: "world" }), []);
    editions.expire(at + 2);
    assert.deepEqual(ids({ q: "東京" }), []);
    assert.deepEqual(ids(), []);
    editions.save({ report: r, key: "b", fingerprints: {} });
    assert.deepEqual(ids({ q: "東京" }), []);
    assert.deepEqual(ids({ q: "sao" }), [r.id]);
  });

  it("paginates equal timestamps both ways across withheld stories and new arrivals", (t) => {
    const { desk, hidden, editions } = archive(t);
    for (let i = 0; i < 57; i++) {
      const r = sampleReport("story" + i);
      r.subjects = ["world", "politics"];
      if (i % 4 === 0) r.sources[0]!.domain = "removed.example";
      editions.save({ report: r, key: "k", fingerprints: {} });
    }
    hidden.add("removed.example");
    const filter: CatalogFilter = { section: "politics", q: "harbour" };
    const first = desk.browse(filter);
    assert.equal(first.reports.length, 20);
    assert.ok(!first.newer && first.older);
    const recent = sampleReport("newest");
    recent.subjects = ["politics"];
    recent.updatedAt++;
    editions.save({ report: recent, key: "late", fingerprints: {} });
    const second = desk.browse({ ...filter, before: first.older });
    const third = desk.browse({ ...filter, before: second.older });
    assert.equal(third.reports.length, 2);
    assert.ok(!third.older && third.newer);
    assert.deepEqual(desk.browse({ ...filter, after: third.newer }).reports, second.reports);
    assert.deepEqual(desk.browse({ ...filter, after: second.newer }).reports, first.reports);
    const ids = [...first.reports, ...second.reports, ...third.reports].map((r) => r.id);
    assert.equal(new Set(ids).size, 42);
    assert.ok(!ids.includes("newest"));
    assert.equal(desk.latest(44).length, 43);
    hidden.clear();
    assert.equal(desk.latest(60).length, 58);
  });

  it("refreshes cached stories and the text index together when another process issues a correction", (t) => {
    const database = folder(t);
    const { editions, desk, ids } = archive(t, database);
    editions.save({ report: sampleReport("run"), key: "source", fingerprints: {} });
    const original = desk.get("run")!;
    const operator = archive(t, database);
    const report = { ...original, headline: "A corrected headline", updatedAt: at + 1, version: 2 };
    assert.ok(operator.editions.save({ report, key: "source", fingerprints: {} }, at));
    assert.deepEqual(ids({ q: "corrected" }), ["run"]);
    assert.equal(desk.get("run")?.version, 2);
    assert.equal(editions.save({ report: original, key: "old", fingerprints: {} }, at), false);
    assert.equal(desk.get("run")?.version, 2);
  });

  it("rolls back a failed filing and keeps the old article and index together", (t) => {
    const { editions, desk, ids } = archive(t);
    const report = sampleReport();
    editions.save({ report, key: "start", fingerprints: {} });
    assert.throws(() => editions.save({
      report: { ...report, version: 2, updatedAt: at + 1, headline: "Uncommitted", subjects: ["world", "world"] },
      key: "failed", fingerprints: {},
    }));
    assert.deepEqual(ids({ q: "Uncommitted" }), []);
    assert.equal(desk.get("harbour")?.version, 1);
    assert.deepEqual(ids({ q: "harbour" }), ["harbour"]);
  });

  it("accepts literal links, retains filters and rejects malformed archive cursors", () => {
    const parse = (s: string) => catalogFilter(new URLSearchParams(s));
    assert.equal(parse(""), undefined);
    assert.deepEqual(parse("view=latest"), {});
    const filter: CatalogFilter = { q: '"World news" & business', section: "business", after: "99-5" };
    assert.deepEqual(parse(catalogPath(filter).split("?")[1]!), filter);
    for (const q of ["section=constructor", "after=0-1", "before=1-5&after=1-4", "before=foo", "before=9999999999999999-9", "q=" + "x".repeat(201)]) {
      assert.throws(() => parse(q));
    }
  });
});
