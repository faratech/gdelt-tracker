import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { Archive } from "../src/server/archive.ts";
import { toMatch } from "../src/server/match.ts";
import { Store } from "../src/server/store.ts";
import { countryOf, Updater, type Status } from "../src/server/updater.ts";
import { findCountry } from "../src/shared/countries.ts";
import { DAY, HOUR, type Timespan } from "../src/shared/time.ts";

const NOW = Date.parse("2026-01-02T12:10:00Z");
/** Stands for a download that fails. */
const BROKEN: object[] = [];
const story = (title: string, extra = {}) => ({
  url: `https://news.example.com/${encodeURIComponent(title)}`, domain: "news.example.com", title,
  image: "", desc: "", lang: "en", ...extra,
});

/** An archive holding these files, given by the time in their name. */
async function setUp(files: Record<string, object[]>, days = 7) {
  let now = NOW;
  const asked: string[] = [];
  const told: Status[] = [];
  const store = new Store(":memory:");
  const archive = new Archive(store, () => now);
  const getFile = async (url: string): Promise<Buffer | null> => {
    if (url.endsWith(".TXT")) return Buffer.from("example.com\tFR\tFrance\n");
    const name = /(\d{12})00\.gal/.exec(url)?.[1] ?? "";
    asked.push(name);
    const lines = files[name];
    if (lines === BROKEN) throw new Error("dropped");
    return lines ? gzipSync(lines.map((l) => JSON.stringify(l)).join("\n")) : null;
  };
  const updater = new Updater(
    store,
    days,
    (status) => {
      told.push(status);
      archive.update(status);
    },
    getFile,
    () => now,
    () => undefined,
  );
  await updater.update();
  const find = (q: string, timespan: Timespan = "24h", country?: string) =>
    archive.search({ q, timespan, country: findCountry(country) ?? null })?.articles.map((a) => a.title);
  return { archive, updater, asked, told, find, advance: (ms: number) => (now += ms) };
}

describe("Archive", () => {
  it("finds whole words in headlines and summaries, newest first", async () => {
    const { find } = await setUp({
      "202601021201": [story("Award season"), story("War ends")],
      "202601020902": [story("Peace talks", { desc: "Both sides say the WAR may end soon" }), story("Two wars, one city"), story("Warsaw")],
    });
    assert.deepEqual(find("war"), ["War ends", "Peace talks", "Two wars, one city"]);
    assert.deepEqual(find("war", "1h"), ["War ends"]);
    assert.deepEqual(find("one  city"), ["Two wars, one city"]);
    assert.deepEqual(find("peace"), ["Peace talks"]);
    assert.deepEqual(find("war peace"), ["Peace talks"], "in any order");
    assert.deepEqual(find("the city of wars"), ["Two wars, one city"], "small words need not match");
    assert.deepEqual(find("season war"), []);
  });

  it("handles other scripts and accents", async () => {
    const { find } = await setUp({ "202601021201": [story("日本で地震発生"), story("Élection à Paris"), story("Über alles")] });
    assert.deepEqual(find("地震"), ["日本で地震発生"]);
    assert.deepEqual(find("élection"), ["Élection à Paris"]);
    assert.deepEqual(find("lection"), []);
    assert.deepEqual(find("ber"), []);
  });

  it("reads each article's details", async () => {
    const { archive } = await setUp({ "202601021202": [story("Flood", { image: "javascript:x", lang: "zh-Hant" }), story("Flood"), { title: "Flood", url: "ftp://x" }] });
    const found = archive.search({ q: "flood", timespan: "1h", country: null });
    assert.deepEqual(found?.articles, [{
      url: "https://news.example.com/Flood", title: "Flood", summary: "", seenAt: Date.parse("2026-01-02T12:00:00Z"), image: null,
      domain: "news.example.com", language: "Chinese", country: "France", relevance: 10,
    }]);
  });

  it("filters by country", async () => {
    const { find } = await setUp({ "202601021201": [story("Flood here"), story("Flood there", { domain: "a.co.uk" })] });
    assert.deepEqual(find("flood", "24h", "France"), ["Flood here"]);
    assert.deepEqual(find("flood", "24h", "United Kingdom"), ["Flood there"]);
  });

  it("gives the newest matches when there are too many, and says so", async () => {
    const many = Array.from({ length: 2100 }, (_, i) => story(`Flood ${i}`));
    const { archive } = await setUp({ "202601021201": [story("Flood now")], "202601020901": many });
    const found = archive.search({ q: "flood", timespan: "24h", country: null });
    assert.equal(found?.articles.length, 2000);
    assert.equal(found?.capped, true);
    assert.equal(found?.articles[0]?.title, "Flood now");
  });

  it("answers quotes, OR, brackets and left-out words, and leaves the rest to GDELT", async () => {
    const { find } = await setUp({
      "202601021201": [story("Wild fire near town"), story("Bushfire near city"), story("Fire in wild storm"), story("Storm nears city")],
    });
    assert.deepEqual(find('("wild fire" OR bushfire)'), ["Wild fire near town", "Bushfire near city"]);
    assert.deepEqual(find('"storm" city'), ["Storm nears city"]);
    assert.deepEqual(find('(storm OR fire) -"wild"'), ["Storm nears city"]);
    assert.deepEqual(find('("storm" (city OR town))'), ["Storm nears city"]);
    for (const q of ['"fire" theme:WAR', '"fire" tone>5', "(fire", "fire)", '(fire OR)', '-"fire"', '()', '"" "fire"']) {
      assert.equal(toMatch(q), null, q);
    }
    for (const q of ['near" OR "x', "title : fire*", "(NOT AND)", "NEAR(a b)"]) assert.doesNotThrow(() => find(q), q);
  });

  it("goes back 7 days, and says so while older files are missing", async () => {
    const files: Record<string, object[]> = {
      "202601021201": [story("New flood")],
      "202512301201": BROKEN,
      "202512281201": [story("Old flood")],
    };
    const { find, told, updater } = await setUp(files);
    assert.deepEqual(find("flood", "7d"), ["New flood", "Old flood"]);
    assert.deepEqual(find("flood", "3d"), ["New flood"]);
    assert.equal(told[0]?.coveredFrom, Date.parse("2026-01-02T00:15:00Z"));
    assert.equal(told.at(-1)?.coveredFrom, Date.parse("2025-12-30T12:15:00Z"));
    files["202512301201"] = [story("Middle flood")];
    await updater.update();
    assert.deepEqual(find("flood", "7d"), ["New flood", "Middle flood", "Old flood"]);
    assert.ok((told.at(-1)?.coveredFrom ?? NOW) <= NOW - 7 * DAY);
  });

  it("lists recent articles in one language, and says when new ones arrive", async () => {
    const files = {
      "202601021201": [story("New"), story("Neu", { lang: "de" }), story("Not German", { lang: "en" })],
      "202601020901": [story("Old")],
    };
    const { archive, updater } = await setUp(files);
    assert.deepEqual([...archive.recent(HOUR, "English")].map((a) => a.title), ["New", "Not German"]);
    let told = 0;
    archive.onArticles = () => told++;
    await updater.update();
    assert.equal(told, 0);
    Object.assign(files, { "202601021202": [story("Late")] });
    await updater.update();
    assert.equal(told, 1);
  });

  it("asks again only for files that may still come, and forgets old ones", async () => {
    const files: Record<string, object[]> = { "202512261401": [story("Old flood")] };
    const { updater, asked, find, advance } = await setUp(files);
    assert.ok(asked.length > 1340 && asked.length < 1350, String(asked.length));
    asked.length = 0;
    files["202601021201"] = [story("New flood")];
    await updater.update();
    assert.ok(asked.length <= 10, String(asked.length));
    assert.deepEqual(find("flood", "7d"), ["New flood", "Old flood"]);
    advance(3 * HOUR);
    await updater.update();
    assert.deepEqual(find("flood", "7d"), ["New flood"]);
  });

  it("expires a populated full-text index and keeps accepting duplicate and new files", () => {
    const store = new Store(":memory:");
    const old = NOW - 7 * DAY;
    const article = (title: string) => ({
      url: `https://news.example/${encodeURIComponent(title)}`, title, summary: "A report on flooding.",
      image: null, domain: "news.example", language: "English", country: "France",
    });
    try {
      // A single row can be discarded without writing an FTS5 tombstone.
      store.add(old, Array.from({ length: 32 }, (_, i) => article(`Old flood ${i}`)));
      store.add(NOW, [article("Recent flood")]);
      store.dropBefore(old + 1);
      assert.deepEqual([...store.files()], [NOW]);
      assert.deepEqual([...store.search('"flood"', 0, null)].map((a) => a.title), ["Recent flood"]);
      store.add(NOW, [article("Duplicate flood")]);
      store.add(NOW + HOUR, [article("New flood")]);
      assert.deepEqual([...store.search('"flood"', 0, null)].map((a) => a.title), ["New flood", "Recent flood"]);
    } finally {
      store.close();
    }
  });

  it("keeps its articles across restarts, and starts again if the file is damaged", () => {
    const folder = mkdtempSync(join(tmpdir(), "news-test-"));
    try {
      const path = join(folder, "deeper", "news.db");
      const time = Date.parse("2026-01-02T12:01:00Z");
      const entry = { url: "https://a.example/", title: "Flood", summary: "", image: null, domain: "a.example", language: "English", country: "" };
      const first = new Store(path);
      first.add(time, [entry]);
      first.add(time, [entry]);
      first.close();
      const second = new Store(path);
      assert.deepEqual([...second.files()], [time]);
      assert.equal([...second.search('"flood"', 0, null)].length, 1);
      second.close();
      writeFileSync(path, "not a database".repeat(1000));
      const third = new Store(path);
      assert.equal(third.files().size, 0);
      third.close();
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it("replaces a file made by an older version", () => {
    const folder = mkdtempSync(join(tmpdir(), "news-test-"));
    try {
      const path = join(folder, "news.db");
      const old = new DatabaseSync(path);
      old.exec("CREATE TABLE articles (url TEXT, title TEXT); PRAGMA user_version = 1;");
      old.close();
      const store = new Store(path);
      store.add(NOW, [{ url: "https://a.example/", title: "Flood", summary: "Water rose", image: null, domain: "a.example", language: "English", country: "" }]);
      assert.equal([...store.search('"flood"', 0, null)][0]?.summary, "Water rose");
      store.close();
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it("knows outlets by parent domain or country ending", () => {
    const outlets = new Map([["globo.com", "Brazil"]]);
    assert.equal(countryOf("g1.globo.com", outlets), "Brazil");
    assert.equal(countryOf("news.de", outlets), "Germany");
    assert.equal(countryOf("bbc.co.uk", outlets), "United Kingdom");
    assert.equal(countryOf("twitch.tv", outlets), "");
    assert.equal(countryOf("other.com", outlets), "");
  });
});
