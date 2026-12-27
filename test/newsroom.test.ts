import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { correctEdition } from "../src/server/desk/correction.ts";
import { Editions } from "../src/server/desk/editions.ts";
import { Editor } from "../src/server/desk/editor.ts";
import { deskPage } from "../src/server/desk/page.ts";
import { siteFrom } from "../src/server/site.ts";
import { editionKey } from "../src/server/desk/evidence.ts";
import { NewsDesk } from "../src/server/desk/newsroom.ts";
import { selection } from "../src/server/desk/service.ts";
import { FreeQuota } from "../src/server/freeQuota.ts";
import { NewsError } from "../src/server/gdelt.ts";
import { Unpublished, type WriteReport } from "../src/server/desk/writer.ts";
import { Removals } from "../src/server/site.ts";
import { idOf } from "../src/shared/links.ts";
import { reportPath } from "../src/shared/reports.ts";
import { DAY, HOUR, MINUTE } from "../src/shared/time.ts";
import type { Article } from "../src/shared/types.ts";
import { article, at, bodyFor, pageText, sampleReport, submission, reference } from "./deskFixtures.ts";

const sources = [article(1), article(2), article(3)];
const read = async (a: Article) => ({ paragraphs: pageText(a), published: null });
const allowed = () => true;
const write: WriteReport = async (material, previous, fresh) => {
  const ids = material.map((m) => m.source);
  if (!previous) return { body: bodyFor(ids) };
  assert.ok(fresh.has(ids[0]!.id));
  return {
    body: bodyFor(ids, "The harbour authority approves the next stage of ferry repairs"),
    change: { text: "Work on the sea wall has been approved by the port authority.", sources: [ids[0]!.id] },
  };
};

describe("developing reports", () => {
  it("publishes an explicit correction with the same address and rejects a stale write", async (t) => {
    const db = new Editions(":memory:");
    t.after(() => db.close());
    const report = sampleReport();
    report.slug = "original-headline";
    const extra = reference(article(3));
    report.sources.push(extra);
    const first = { report, key: "initial", fingerprints: {} };
    db.save(first);
    const revision = { ...submission(), change: { text: "The port authority approved the work on Monday.", sources: [1] } };
    revision.happened[0]!.text += " Engineers gave clearance after the inspection.";
    const ids = report.sources.slice(0, 2).map((s) => s.id);
    const corrected = await correctEdition(first, revision, read, at + 1, ids);
    assert.equal(corrected.report.publishedAt, at);
    assert.equal(reportPath(corrected.report), reportPath(report));
    assert.equal(corrected.report.version, 2);
    assert.equal(corrected.report.updates[0]?.correction, true);
    assert.match(corrected.report.updates[0]!.text, /^Correction\./u);
    assert.deepEqual(corrected.report.updates[0]!.earlierSources, [extra]);
    assert.equal(db.save(corrected, at), true);
    assert.equal(db.save(first, at), false);
    assert.equal(db.get("harbour")?.report.version, 2);
    const desk = new NewsDesk({ editions: db, read, write, allowed: (s) => s.domain !== extra.domain });
    assert.equal(desk.get("harbour"), null);
    await assert.rejects(correctEdition(first, revision, async () => null, at + 2));
    await assert.rejects(correctEdition(first, revision, read, at + 2, [ids[0]!, "new-url"]));
    await assert.rejects(correctEdition(first, revision, read, at + 2, [ids[0]!, ids[0]!]));
    await assert.rejects(correctEdition(first, { ...revision, change: { text: "The first trip had 922 passengers.", sources: [1] } }, read, at + 2, ids));
    await assert.rejects(correctEdition(first, submission(), read, at + 2));
  });

  it("stops circulating an explicitly corrected headline in new links and keeps the original ID", (t) => {
    const db = new Editions(":memory:");
    t.after(() => db.close());
    const report = sampleReport();
    report.slug = "early-incorrect-headline";
    report.updates = [{ at, correction: true, text: "Correction. An earlier headline gave the wrong figure.", sources: report.sources }];
    db.save({ report, key: "corrected", fingerprints: {} });
    assert.equal(reportPath(db.get(report.id!)!.report), "/reports/harbour");
    assert.equal(reportPath(db.latest(20)[0]!), "/reports/harbour");
  });

  it("shares work, keeps the permanent address and resumes after a restart without storing publisher prose", async (t) => {
    const folder = mkdtempSync(join(tmpdir(), "gdelt-desk-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const path = join(folder, "reports.db");
    let time = at, generations = 0, reads = 0, requests = 0;
    const options = {
      allowed, now: () => time, read: async (a: Article) => { reads++; return read(a); },
      write: ((...args) => { generations++; return write(...args); }) as WriteReport,
    };
    let editions = new Editions(path);
    let desk = new NewsDesk({ editions, ...options });
    const reserve = () => { requests++; };
    const [first, second] = await Promise.all([desk.request("ferry", sources, reserve), desk.request("ferry", sources, reserve)]);
    assert.ok(first);
    assert.deepEqual(first, second);
    assert.equal(first.version, 1);
    assert.equal(generations, 1);
    assert.equal(requests, 1);
    assert.equal(reads, 3);
    editions.close();
    assert.equal(readFileSync(path).includes(Buffer.from(pageText(sources[0]!)[0]!)), false);
    editions = new Editions(path);
    t.after(() => editions.close());
    desk = new NewsDesk({ editions, ...options });
    assert.deepEqual(await desk.request("ferry", sources, reserve), first);
    assert.equal(reads, 3);
    time += HOUR;
    const unchanged = await desk.request("ferry", sources, reserve);
    assert.equal(unchanged?.checkedAt, time);
    assert.equal(unchanged?.updatedAt, at);
    assert.equal(generations, 1);
    time += MINUTE;
    const changed = await desk.request("ferry", [article(5), ...sources]);
    assert.ok(changed);
    assert.equal(changed.version, 2);
    assert.equal(reportPath(changed), reportPath(first));
    assert.notEqual(changed.headline, first.headline);
    assert.equal(changed.publishedAt, first.publishedAt);
    assert.equal(changed.updatedAt, time);
    assert.equal(changed.updates[0]?.sources[0]?.url, article(5).url);
    assert.equal(generations, 2);
    assert.deepEqual(desk.latest(10), [changed]);
    editions.expire(time + DAY);
    assert.equal(desk.get("ferry"), null);
  });

  it("serves an existing edition immediately while one refresh is shared by active readers", async (t) => {
    const editions = new Editions(":memory:");
    t.after(() => editions.close());
    const ready = Promise.withResolvers<void>();
    const desk = new NewsDesk({ editions, read, allowed, write: async (...args) => {
      if (args[1]) await ready.promise;
      return write(...args);
    } });
    const first = await desk.request("test", sources);
    let requests = 0;
    const group = [article(8), ...sources];
    const reserve = () => { requests++; };
    assert.deepEqual(await desk.open("test", sources, reserve), { report: first });
    assert.deepEqual(await desk.open("test", group, reserve), { report: first, checking: true });
    assert.deepEqual(await desk.open("test", group, reserve), { report: first, checking: true });
    assert.equal(requests, 1);
    ready.resolve();
    assert.equal((await desk.request("test", group))?.version, 2);
    assert.equal((await desk.open("test", group, reserve)).report?.version, 2);
    assert.equal(requests, 1);
  });

  it("does not publish a new version for repeat coverage and never replaces good copy on failure", async (t) => {
    let time = at, calls = 0;
    const editions = new Editions(":memory:");
    t.after(() => editions.close());
    const desk = new NewsDesk({ editions, allowed, read, now: () => time, write: async (...args) => {
      calls++;
      if (calls === 1) return write(...args);
      if (calls === 2) return null;
      throw new Error("Provider unavailable");
    } });
    const first = await desk.request("test", sources);
    time += 10 * MINUTE;
    const check = await desk.request("test", [article(4), ...sources]);
    assert.deepEqual(check, { ...first, checkedAt: time });
    assert.equal(calls, 2);
    time += MINUTE;
    const failed = await desk.request("test", [article(5), ...sources]);
    assert.deepEqual(failed, check);
    assert.deepEqual(desk.get("test"), check);
    assert.equal(calls, 3);
    const blocked = new NewsDesk({ editions, allowed, read: async () => null, write });
    assert.deepEqual(await blocked.request("test", [article(6), ...sources]), check);
    assert.equal(await blocked.request("none", [article(11)]), null);
  });

  it("returns an intervening correction or withdrawal even when the refresh fails or finds no articles", async (t) => {
    const folder = mkdtempSync(join(tmpdir(), "desk-race-"));
    const editions = new Editions(join(folder, "reports.db"));
    const operator = new Editions(join(folder, "reports.db"));
    t.after(() => { operator.close(); editions.close(); rmSync(folder, { recursive: true, force: true }); });
    for (const mode of ["withheld", "unavailable", "removed"]) {
      const report = sampleReport(mode);
      const entry = { report, key: "original", fingerprints: {} };
      editions.save(entry);
      const started = Promise.withResolvers<void>();
      const proceed = Promise.withResolvers<void>();
      const desk = new NewsDesk({ editions, allowed, read: async (a) => {
        started.resolve();
        await proceed.promise;
        return mode === "unavailable" ? null : read(a);
      }, write: async () => { throw new Unpublished("insufficient_evidence"); } });
      const pending = desk.request(mode, sources);
      await started.promise;
      if (mode === "removed") operator.expire(at + 1);
      else operator.save({ ...entry, report: { ...report, version: 2, headline: "Corrected ferry story", updatedAt: at + 1 } });
      proceed.resolve();
      const found = await pending;
      if (mode === "removed") assert.equal(found, null);
      else assert.equal(found?.headline, "Corrected ferry story");
    }
  });

  it("shares one job per selection, then compares new sources that arrived during a review", async (t) => {
    const editions = new Editions(":memory:");
    t.after(() => editions.close());
    const release = Promise.withResolvers<void>();
    let calls = 0;
    const desk = new NewsDesk({ editions, read, allowed, write: async (...args) => {
      calls++;
      await release.promise;
      return write(...args);
    } });
    const initial = desk.request("developing", sources);
    const changed = [article(8), ...sources];
    const second = desk.request("developing", changed);
    const third = desk.request("developing", changed);
    release.resolve();
    assert.equal((await initial)?.version, 1);
    assert.equal((await second)?.version, 2);
    assert.deepEqual(await second, await third);
    assert.equal(calls, 2);
    assert.equal(editions.get("developing")?.key, editionKey(desk.sources(changed)));
  });

  it("isolates an unsuccessful private draft from public news desk work on the same reports", async (t) => {
    const editions = new Editions(":memory:");
    t.after(() => editions.close());
    let calls = 0;
    const desk = new NewsDesk({ editions, read, allowed, write: async (...args) => {
      if (!calls++) throw new Unpublished("insufficient_evidence");
      return write(...args);
    } });
    await assert.rejects(desk.request(null, sources), Unpublished);
    await assert.rejects(desk.request(null, sources), Unpublished);
    assert.equal((await desk.request("public", sources))?.version, 1);
    assert.equal(calls, 2);
  });

  it("never publishes a private selection, or silently adds outlets that a reader filtered out", async (t) => {
    const editions = new Editions(":memory:");
    t.after(() => editions.close());
    const filtered = selection([idOf(sources[1]!.url)], sources, false);
    assert.deepEqual(filtered, [sources[1]]);
    assert.throws(() => selection([], sources, true));
    assert.throws(() => selection(["unknown"], sources, false));
    assert.throws(() => selection(["id", "id"], sources, false));
    const unrelated = article(98, "Central bank lowers rates after inflation falls");
    assert.deepEqual(selection([idOf(unrelated.url), idOf(sources[0]!.url)], [...sources, unrelated], true), [unrelated]);
    let calls = 0;
    const desk = new NewsDesk({ editions, allowed, read, write: async (...args) => { calls++; return write(...args); } });
    const report = await desk.request(null, filtered);
    assert.equal(report?.id, null);
    assert.equal(report?.sources.length, 1);
    assert.equal(report?.sources[0]?.url, sources[1]!.url);
    assert.deepEqual(await desk.request(null, filtered), report);
    assert.equal(calls, 1);
    assert.deepEqual(desk.latest(10), []);
    assert.throws(() => editions.save({ report: sampleReport(null), fingerprints: {}, key: "" }));
  });

  it("applies removals to articles, old update links and work still in progress", async (t) => {
    const removals = new Removals();
    const editions = new Editions(":memory:");
    t.after(() => editions.close());
    const desk = new NewsDesk({ editions, read, allowed: (a) => !removals.has(a), write });
    const first = await desk.request("old", sources);
    removals.read(first!.sources[0]!.domain);
    assert.equal(desk.get("old"), null);
    assert.deepEqual(desk.latest(20), []);
    removals.read("retired.example");
    const old = sampleReport("history");
    old.updates.push({ at, text: "A change of route.", sources: [{ ...old.sources[0]!, domain: "retired.example" }] });
    editions.save({ report: old, key: "", fingerprints: {} });
    assert.equal(desk.get("history"), null);
    const changed = new NewsDesk({ editions, read, allowed: (a) => !removals.has(a), write: async (...args) => {
      removals.read(sources[0]!.domain);
      return write(...args);
    } });
    assert.equal(await changed.request("late", sources), null);
    assert.equal(editions.get("late"), null);
  });

  it("shows only current, public, removal-safe previews and invalidates cached hits and misses", async (t) => {
    const editions = new Editions(":memory:");
    const removals = new Removals();
    const desk = new NewsDesk({ editions, read, allowed: (a) => !removals.has(a), write });
    const editor = new Editor({ editions, desk, perHour: 0, days: 0, idFor: () => "river12" });
    t.after(() => { editor.close(); editions.close(); });
    const groups = [sources];
    editor.accept(groups);
    const key = idOf(sources.at(-1)!.url);
    assert.deepEqual(editor.previews(groups), {});
    const first = await desk.request("river12", sources);
    assert.deepEqual(editor.previews(groups), { [key]: {
      id: "river12", slug: first!.slug, headline: first!.headline, lead: first!.happened[0]!.text, version: 1,
      updatedAt: first!.updatedAt, sourceCount: first!.sources.length,
    } });
    const next = [article(9), ...sources];
    editor.accept([next]);
    await desk.request("river12", next);
    assert.equal(editor.previews([next])[key]?.version, 2);
    removals.read(next[0]!.domain);
    assert.deepEqual(editor.previews([next]), {});
    removals.read("");
    assert.equal(editor.previews([next])[key]?.version, 2);
    editions.expire(Date.now() + DAY);
    assert.deepEqual(editor.previews([next]), {});
  });

  it("moves past unreadable stories across restarts and revisits them when their sources change", async (t) => {
    const folder = mkdtempSync(join(tmpdir(), "gdelt-work-"));
    const groups = [10, 20, 30].map((i) => [article(i + 2), article(i + 1), article(i)]);
    const ids = new Map(groups.flatMap((g, i) => g.map((a) => [idOf(a.url), String(i)] as const)));
    const path = join(folder, "reports.db");
    let time = at;
    const now = () => time;
    const attempts: string[] = [];
    const step = async () => {
      const editions = new Editions(path);
      const desk = new NewsDesk({ editions, allowed, write, now, read: async (a) => {
        attempts.push(a.domain);
        return null;
      } });
      const editor = new Editor({ editions, desk, now, perHour: 8, days: 7, idFor: (name) => ids.get(name) ?? null });
      try {
        editor.accept(groups);
        await editor.work();
      } finally {
        editor.close();
        editions.close();
      }
    };
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    for (let i = 0; i < 4; i++) {
      await step();
      time += 12 * MINUTE;
    }
    assert.deepEqual(attempts, groups.flat().map((a) => a.domain));
    const extra = article(14);
    ids.set(idOf(extra.url), "0");
    groups[0]!.unshift(extra);
    await step();
    assert.equal(attempts.length, 13);
    assert.ok(attempts.slice(9).includes(extra.domain));
    time += HOUR;
    await step();
    assert.equal(attempts.length, 17);
  });

  it("automatically checks for new sources and alternates developing stories with new ones under the hourly cap", async (t) => {
    const editions = new Editions(":memory:");
    const ids = new Set(sources.map((a) => idOf(a.url)));
    ids.add(idOf(article(9).url));
    let time = at;
    const now = () => time;
    const desk = new NewsDesk({ editions, read, allowed, write, now });
    const editor = new Editor({ editions, desk, perHour: 3, days: 7, idFor: (name) => ids.has(name) ? "alpha" : "bravo", now });
    t.after(() => { editor.close(); editions.close(); });
    editor.accept([sources]);
    await editor.work();
    assert.equal(desk.get("alpha")?.version, 1);
    time += 15 * MINUTE;
    const next = [article(9), ...sources];
    const other = [article(11), article(12), article(13)];
    editor.accept([next, other]);
    assert.deepEqual(editor.articles("alpha"), next);
    await editor.work();
    assert.equal(desk.get("alpha")?.version, 2);
    assert.equal(desk.get("bravo"), null);
    await editor.work();
    assert.equal(desk.get("bravo")?.version, 1);
    assert.equal(editions.reserve(time, 3, "charlie", "new"), false);
    assert.equal(editions.attempted(time).has("charlie"), false);
    assert.equal(editions.reserve(time + HOUR, 3, "charlie", "new"), true);
    assert.deepEqual([...editions.attempted(time + HOUR).keys()], ["charlie"]);
    editor.accept([]);
    assert.equal(editor.articles("alpha"), undefined);
  });
});

describe("automatic Top stories coverage", () => {
  const groups = Array.from({ length: 34 }, (_, i) => [article(i * 100 + 2), article(i * 100 + 1)]);
  const names = new Map(groups.flatMap((g, i) => g.map((a) => [idOf(a.url), "s" + i] as const)));
  const idFor = (name: string) => names.get(name) ?? null;

  it("prepares all thirty top stories without a reader, then spends spare capacity on sections", async (t) => {
    const editions = new Editions(":memory:");
    let time = at, generations = 0;
    const now = () => time;
    const quota = new FreeQuota(async () => ({ data: { free_model_daily_requests: { limit: 1000, remaining: 940 } } }), now);
    quota.persist(editions);
    const desk = new NewsDesk({ editions, read, allowed, now, write: async (...args) => {
      generations++;
      for (let i = 0; i < 3; i++) quota.take();
      return write(...args);
    } });
    const editor = new Editor({ desk, editions, quota, perHour: null, days: 7, idFor, now });
    t.after(() => { editor.close(); editions.close(); });
    editor.accept(groups, 30);
    assert.deepEqual(editor.storyIds(groups.slice(0, 2)), {
      [idOf(groups[0]![1]!.url)]: "s0",
      [idOf(groups[1]![1]!.url)]: "s1",
    });
    assert.deepEqual(editor.coverage(), { top: 30, published: 0, queued: 30, checking: 0, waiting: 0, updating: 0, latest: 0 });
    for (let i = 0; i < 30; i++) {
      await editor.work();
      time += 15_000;
    }
    assert.deepEqual(editor.coverage(), { top: 30, published: 30, queued: 0, checking: 0, waiting: 0, updating: 0, latest: time - 15_000 });
    assert.equal(Object.keys(editor.previews(groups)).length, 30);
    assert.equal(desk.get("s30"), null);
    assert.equal(editions.callsSince(at).length, 90);
    await editor.work();
    assert.ok(desk.get("s30"));
    assert.deepEqual(editor.frontPage().map((r) => r.id), groups.slice(0, 31).map((_, i) => "s" + i));
    // A changed story jumps ahead of the sections without a 10-minute hold.
    const extra = article(90);
    const changed = [[...groups[0]!, extra], ...groups.slice(1)];
    editor.accept(changed, 30);
    await editor.work();
    assert.equal(desk.get("s0")?.version, 2);
    assert.equal(desk.get("s31"), null);
    editor.accept(changed.slice(0, 30));
    await editor.work();
    assert.equal(generations, 32);
    time += HOUR;
    await editor.work();
    assert.equal(generations, 32);
    assert.equal(editions.callsSince(at).length, 96);
  });

  it("lets a changed story through when missing first editions are all retries", async (t) => {
    const editions = new Editions(":memory:");
    let time = at;
    const now = () => time;
    const quota = new FreeQuota(async () => ({ data: { free_model_daily_requests: { limit: 1000, remaining: 120 } } }), now);
    const desk = new NewsDesk({ editions, read, allowed, write, now });
    const editor = new Editor({ desk, editions, quota, perHour: null, days: 7, idFor, now });
    t.after(() => { editor.close(); editions.close(); });
    const group = groups[0]!;
    const blocked = groups[1]!;
    await desk.request("s0", group);
    editions.reserve(time, null, "s1", editionKey(desk.sources(blocked)));
    editions.defer("s1", 1, "provider", time + MINUTE);
    time += 2 * MINUTE;
    const changed = [group[0]!, article(9), group[1]!];
    editor.accept([changed, blocked]);
    await editor.work();
    assert.equal(desk.get("s0")?.version, 2);
    assert.equal(desk.get("s1"), null);
    await editor.work();
    assert.equal(desk.get("s1")?.version, 1);
  });

  it("gives every section lead a turn before using surplus capacity for lower stories", async (t) => {
    const editions = new Editions(":memory:");
    const now = () => at;
    const quota = new FreeQuota(async () => ({ data: { free_model_daily_requests: { limit: 1000, remaining: 330 } } }), now);
    const desk = new NewsDesk({ editions, read, allowed, write, now });
    const editor = new Editor({ desk, editions, quota, perHour: null, days: 7, idFor, now });
    t.after(() => { editor.close(); editions.close(); });
    editor.accept(groups.slice(0, 7), 4, 2);
    await quota.refresh();
    assert.equal(quota.wait("update", 4, 0, 0), 0);
    assert.ok(quota.wait("section", 4, 0, 0) > 0);
    for (let i = 0; i < 6; i++) {
      await editor.work();
      assert.ok(desk.get("s" + i));
      assert.equal(desk.get("s" + (i + 1)), null);
    }
    await editor.work();
    assert.equal(editor.coverage().published, 4);
    assert.deepEqual(editor.coverage().picks, { total: 2, published: 2, latest: at });
    assert.equal(desk.get("s6"), null);
    assert.deepEqual(editor.frontPage().map((r) => r.id), ["s0", "s1", "s2", "s3", "s4", "s5"]);
    const page = deskPage("<!-- reports -->", siteFrom({}), "https://paper.test",
      [...editor.frontPage(), sampleReport("past")], null, editor.coverage());
    assert.match(page, /Covering 4 of 4 top stories · 2 of 2 section picks/);
    assert.ok(page.indexOf("/reports/s3/") < page.indexOf("Across the sections"));
    assert.ok(page.indexOf("Across the sections") < page.indexOf("/reports/s4/"));
    assert.ok(page.indexOf("/reports/s5/") < page.indexOf("More coverage"));
  });

  it("reads a newly arriving publisher outside the first 24 and skips a syndicated repeat", async (t) => {
    const editions = new Editions(":memory:");
    t.after(() => editions.close());
    const group = Array.from({ length: 40 }, (_, i) => article(100 + i));
    const late = article(7);
    const wire = article(8);
    const seen: string[] = [];
    let calls = 0, anchor: Article | undefined;
    const desk = new NewsDesk({
      editions, allowed,
      read: async (a) => {
        seen.push(a.url);
        return read(a === wire ? anchor! : a);
      },
      write: async (material, previous, fresh) => {
        calls++;
        if (previous) assert.ok(fresh.has(idOf(late.url)));
        else {
          const full = material.map((m) => m.source);
          anchor = group.find((a) => a.url === full[0]!.url);
          return { body: bodyFor(full) };
        }
        return null;
      },
    });
    assert.ok(await desk.request("coverage", group));
    assert.equal(calls, 1);
    assert.ok(anchor);
    seen.length = 0;
    await desk.request("coverage", [...group, late]);
    assert.ok(seen.slice(0, 6).includes(late.url));
    assert.equal(calls, 2);
    seen.length = 0;
    await desk.request("coverage", [...group, late, wire]);
    assert.ok(seen.slice(0, 6).includes(wire.url));
    assert.equal(calls, 2);
  });

  it("keeps two background slots, avoids duplicate work, and discards stale queued stories", async (t) => {
    const editions = new Editions(":memory:");
    const started = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    let count = 0, active = 0;
    const desk = new NewsDesk({ editions, read, allowed, write: async (...args) => {
      assert.ok(++active <= 2);
      if (++count === 2) started.resolve();
      await ready.promise;
      active--;
      return write(...args);
    } });
    const editor = new Editor({ desk, editions, perHour: null, days: 7, idFor });
    t.after(() => { editor.close(); editions.close(); });
    editor.accept(groups);
    const jobs = Promise.all([editor.work(), editor.work(), editor.work()]);
    await started.promise;
    assert.equal(editor.coverage().checking, 2);
    editor.accept([groups[9]!]);
    ready.resolve();
    await jobs;
    await editor.work();
    assert.equal(count, 3);
    assert.ok(desk.get("s0") && desk.get("s1") && desk.get("s9"));
    assert.equal(desk.get("s2"), null);
    assert.equal(editor.coverage().published, 1);
  });

  it("backs off held drafts and busy providers separately but new sources can start immediately", async (t) => {
    const editions = new Editions(":memory:");
    let time = at, generations = 0;
    const now = () => time;
    const desk = new NewsDesk({ editions, read, allowed, now, write: async (...args) => {
      if (++generations === 1) throw new Unpublished("withheld");
      if (generations === 2) throw new NewsError("upstream_busy", "Busy", 60);
      return write(...args);
    } });
    const editor = new Editor({ desk, editions, perHour: null, days: 7, now, idFor });
    t.after(() => { editor.close(); editions.close(); });
    editor.accept(groups.slice(0, 2));
    await editor.work();
    await editor.work();
    assert.equal(editor.coverage().waiting, 2);
    assert.equal(editions.attempted(time).get("s0")?.reason, "review");
    assert.equal(editions.attempted(time).get("s1")?.reason, "provider");
    time += MINUTE + 1;
    await editor.work();
    assert.ok(desk.get("s1"));
    await editor.work();
    assert.equal(generations, 3);
    editor.accept([[...groups[0]!, article(3)], groups[1]!]);
    await editor.work();
    assert.ok(desk.get("s0"));
    assert.equal(generations, 4);
    assert.equal(editor.coverage().waiting, 0);
  });

  it("recovers a reservation interrupted before a model response, without waiting an hour", async (t) => {
    let time = at;
    const now = () => time;
    const editions = new Editions(":memory:");
    const desk = new NewsDesk({ editions, read, allowed, write, now });
    const editor = new Editor({ desk, editions, now, perHour: null, days: 7, idFor });
    t.after(() => { editor.close(); editions.close(); });
    editions.reserve(time, null, "s0", editionKey(desk.sources(groups[0]!)));
    editor.accept([groups[0]!]);
    await editor.work();
    assert.equal(desk.get("s0"), null);
    time += MINUTE;
    await editor.work();
    assert.ok(desk.get("s0"));
  });

  it("suspends automatic work on exhaustion and preserves the on-demand-only setting", async (t) => {
    const editions = new Editions(":memory:");
    const quota = new FreeQuota(async () => ({ data: { free_model_daily_requests: { limit: 50, remaining: 0 } } }));
    const desk = new NewsDesk({ editions, read, allowed, write });
    t.after(() => editions.close());
    for (const options of [{ perHour: null, quota }, { perHour: 0 }]) {
      const editor = new Editor({ desk, editions, days: 7, idFor, ...options });
      editor.accept(groups);
      await editor.work();
      editor.close();
      assert.equal(editions.attempted(Date.now()).size, 0);
      assert.equal(desk.latest(10).length, 0);
    }
  });
});
