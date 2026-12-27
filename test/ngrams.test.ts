import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { Archive } from "../src/server/archive.ts";
import { GramFeed } from "../src/server/ngramFeed.ts";
import { GRAM_DELAY, GRAM_WINDOW, GramIndex, gramQuery } from "../src/server/ngramIndex.ts";
import { buildGrams, phraseId, phraseKey } from "../src/server/ngramTerms.ts";
import { Reader } from "../src/server/reader.ts";
import { QUARTER, Store } from "../src/server/store.ts";
import { findCountry } from "../src/shared/countries.ts";
import { sectionBit } from "../src/shared/sections.ts";
import { HOUR, MINUTE } from "../src/shared/time.ts";

const now = Date.parse("2026-12-14T16:10:00Z");
const at = now - 9 * MINUTE;
const older = at - QUARTER;
const first = "https://local.example.fr/article";
const another = "https://news.example.ca/article";
const row = (url: string, id = 1, language = "en") =>
  ({ url, ID: id, title: "A different headline about Paris", lang: language, img: "javascript:void(0)" });
const toc = (time: number, rows = [row(first)]) =>
  gzipSync(rows.map((r) => JSON.stringify({ ...r, date: new Date(time).toISOString() })).join("\n"));
const article = { title: "The city council voted today", summary: "Residents say the new building will help the neighbourhood.",
  url: first, domain: "local.example.fr", language: "English", country: "France", image: null };
const counts = gzipSync("1\tMinistry of Natural Resources,\t3\n1\tof Natural Resources, said\t3\n1\tNatural Resources, said that\t3\n" +
  "1\tartificial intelligence is here\t1\n1\tArtificial Intelligence moves fast\t1\n1\tenvironmental research team met\t2\n" +
  "1\tFinal words\t1\n1\twords.\t1\n1\tInvalid data is excluded\t-2\n2\tpublic health agency acted\t4\n");
const lookup = (db: GramIndex, q: string) =>
  [...db.lookup(gramQuery(q)!, now - HOUR)].flatMap((b) => b.articles.map((a) => a.url));

describe("GDELT Web NGrams", () => {
  it("joins only matching minute IDs and supports normalized one to four word phrases, including tail rows", async () => {
    const index = new GramIndex(":memory:");
    const batch = await buildGrams(at, toc(at, [row(first), row(another, 2)]), counts);
    assert.equal(batch.documents, 2);
    assert.equal(batch.catalog[0]?.image, null);
    assert.ok(index.save(batch, now));
    assert.ok(!index.save(batch, now));
    const different = "https://elsewhere.test/story";
    assert.ok(index.save(await buildGrams(older, toc(older, [row(different)]), gzipSync("1\tSecond city goes green\t1")), now));
    for (const phrase of ["ministry", "Ministry of", "Ministry of Natural", "ministry of natural resources", "final words", "words"]) {
      assert.deepEqual(lookup(index, `"${phrase}"`), [first]);
    }
    assert.deepEqual(lookup(index, "MINISTRY intelligence"), [first]);
    assert.deepEqual(lookup(index, 'ministry "public health"'), []);
    assert.deepEqual(lookup(index, "invalid"), []);
    assert.deepEqual(lookup(index, '"resources natural"'), []);
    assert.deepEqual(lookup(index, '"second city"'), [different]);
    assert.deepEqual(lookup(index, '"public health"'), [another]);
    const signal = batch.signals[0]?.[1];
    assert.equal(signal?.sections, sectionBit("technology") | sectionBit("science"));
    assert.ok(signal?.phrases.includes(phraseId(phraseKey("natural resources"))));
    const news = index.news();
    assert.equal(news.documents, 3);
    assert.equal(news.latest, at);
    assert.equal(news.oldest, older);
    assert.ok(index.expire(at + GRAM_WINDOW + 1));
    assert.equal(index.news().batches, 0);
    assert.deepEqual(lookup(index, "ministry"), []);
    index.close();
  });

  it("finds interior phrases without double counting overlapping windows", async () => {
    const index = new GramIndex(":memory:");
    const data = gzipSync("1\tProposed new clinical trial\t1\n1\tnew clinical trial planned\t1\n1\tclinical trial planned tomorrow\t1\n");
    const batch = await buildGrams(at, toc(at), data);
    assert.equal(batch.signals.length, 0);
    index.save(batch, now);
    assert.deepEqual(lookup(index, '"planned tomorrow"'), [first]);
    assert.deepEqual(lookup(index, '"clinical trial"'), [first]);
    index.close();
  });

  it("never weakens an expression it cannot answer and rejects a mismatched, corrupt or ambiguous lookup", async () => {
    for (const q of ['"one two three four five"', "one OR two", "public -health", 'public -"health agency"',
      "sourcecountry:FR", "tone>3", "(city council)", '""', "one two three four five six seven eight nine"]) assert.equal(gramQuery(q), null, q);
    await assert.rejects(buildGrams(at, toc(older), counts));
    await assert.rejects(buildGrams(at, toc(at, [row(first), row(another)]), counts));
    await assert.rejects(buildGrams(at, toc(at), gzipSync("7\tnot in lookup\t1")));
    await assert.rejects(buildGrams(at, toc(at), Buffer.from("broken")));
    await assert.rejects(buildGrams(at, toc(at), gzipSync("2\tlater\t1\n1\tearlier\t1")));
  });

  it("follows the five minute publishing delay, prioritizes the newest eligible file and tolerates gaps", async () => {
    const index = new GramIndex(":memory:");
    const asked: string[] = [];
    const times = [older, at, now - MINUTE, now + QUARTER, now - 13 * HOUR];
    let missing = true;
    const feed = new GramFeed(index, async (url) => {
      asked.push(url);
      if (url.includes("160100") && missing) return null;
      return url.endsWith(".toc.json.gz") ? toc(url.includes("160100") ? at : older) : counts;
    });
    assert.equal(await feed.step(times, now), "missing");
    assert.deepEqual(asked, ["https://data.gdeltproject.org/gdeltv5/weblegacy/ngrams/20261214160100.toc.json.gz"]);
    assert.equal(await feed.step(times, now), "added");
    assert.equal(index.news().latest, older);
    assert.equal(await feed.step(times, now), "idle");
    assert.equal(asked.length, 3);
    missing = false;
    assert.equal(await feed.step([older, at], now + 10 * MINUTE), "added");
    assert.equal(asked.at(-1), "https://data.gdeltproject.org/gdeltv5/weblegacy/ngrams/20261214160100.ngrams.txt.gz");
    assert.equal(index.news().latest, at);
    assert.equal(GRAM_DELAY, 5 * MINUTE);
    index.close();
  });

  it("returns TOC-only URLs, enriches archive matches, deduplicates, and enforces every source and time filter", async () => {
    const db = new Store(":memory:");
    db.add(at, [article]);
    const archive = new Archive(db, () => now);
    archive.update({ updatedAt: now, added: true, coveredFrom: now - 7 * 24 * HOUR });
    const index = new GramIndex(":memory:");
    archive.gramReader = index;
    const query = { q: '"natural resources"', timespan: "1h" as const, country: null };
    const more = gzipSync("1\tnatural resources board approves\t3\n1\tcity council meets Monday\t1\n2\tnatural resources board approves\t2");
    index.save(await buildGrams(at, toc(at, [row(first), row(another, 2, "fr")]), more), now);
    const result = archive.search(query)!;
    assert.equal(result.articles.length, 2);
    assert.equal(result.articles[0]?.summary, article.summary);
    assert.ok(result.articles.every((a) => a.inText));
    assert.equal(result.webNgrams?.covered, true);
    assert.equal(archive.search({ ...query, timespan: "24h" })?.webNgrams?.covered, false);
    const direct = archive.search({ ...query, q: '"city council"' })!.articles;
    assert.equal(direct.length, 1);
    assert.equal(direct[0]?.inText, undefined);
    assert.equal(archive.search({ ...query, country: findCountry("Canada")! })?.articles[0]?.url, another);
    assert.equal(archive.search({ ...query, language: "English" })?.articles.length, 1);
    assert.equal(archive.search({ ...query, language: "French" })?.articles[0]?.url, another);
    assert.equal(archive.search({ ...query, domain: "example.fr" })?.articles.length, 1);
    assert.equal(archive.search({ ...query, domain: "evil.example.fr" })?.articles.length, 0);
    const range = { from: "2026-12-13", to: "2026-12-13" };
    assert.equal(archive.search({ ...query, range })?.articles.length, 0);
    db.add(older, [article]);
    assert.equal(archive.search(query)?.webNgrams?.covered, false);
    db.close();
    index.close();
  });

  it("adds phrase hits in the read-only search worker and invalidates cached answers on index changes", async () => {
    const folder = mkdtempSync(join(tmpdir(), "phrases-"));
    const file = join(folder, "news.db");
    const db = new Store(file);
    const index = new GramIndex(file);
    const reader = new Reader(file, () => assert.fail("No archive rebuild"));
    try {
      db.add(at, [article]);
      const status = { updatedAt: now, coveredFrom: now - HOUR, added: false };
      const query = { q: '"ministry of natural resources"', timespan: "1h" as const, country: null };
      assert.equal((await reader.find(query, status, now))?.articles.length, 0);
      index.save(await buildGrams(at, toc(at), counts), now);
      const ready = await reader.find(query, { ...status, gramVersion: index.news().entries }, now);
      assert.equal(ready?.articles.length, 1);
      assert.equal(ready?.articles[0]?.url, first);
      assert.equal(ready?.articles[0]?.inText, true);
    } finally {
      reader.close();
      db.close();
      index.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
