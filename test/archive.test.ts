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
import { announcedFile, countryOf, Updater, type Status } from "../src/server/updater.ts";
import { findCountry } from "../src/shared/countries.ts";
import { DAY, HOUR, MINUTE, type Timespan } from "../src/shared/time.ts";

const NOW = Date.parse("2026-01-02T12:10:00Z");
/** Stands for a download that fails. */
const BROKEN: object[] = [];
const story = (title: string, extra = {}) => ({
  url: `https://news.example.com/${encodeURIComponent(title)}`, domain: "news.example.com", title,
  image: "", desc: "", lang: "en", ...extra,
});

/** An archive holding these files, given by the time in their name. */
async function setUp(files: Record<string, object[]>, days = 7, metadata: Record<string, object[]> = {}, enabled = true) {
  let now = NOW;
  const asked: string[] = [];
  const told: Status[] = [];
  const secondary: string[] = [];
  const store = new Store(":memory:");
  const archive = new Archive(store, () => now);
  const getFile = async (url: string): Promise<Buffer | null> => {
    if (url.endsWith(".TXT")) return Buffer.from("example.com\tFR\tFrance\n");
    const name = /(\d{12})00\.(?:gal|gemg)/.exec(url)?.[1] ?? "";
    const embedded = url.includes("/gemg/");
    (embedded ? secondary : asked).push(name);
    const lines = (embedded ? metadata : files)[name];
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
    enabled,
  );
  await updater.update();
  const find = (q: string, timespan: Timespan = "24h", country?: string) =>
    archive.search({ q, timespan, country: findCountry(country) ?? null })?.articles.map((a) => a.title);
  return { archive, updater, asked, secondary, store, told, find, advance: (ms: number) => (now += ms) };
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

  it("uses older GAL publication dates only for the edition and keeps the search clock unchanged", async () => {
    const { archive } = await setUp({ "202601021201": [
      story("Flood old", { date: "2025-12-24T20:00:03.000Z" }),
      story("Flood now", { date: "2026-01-02T12:01:00.000Z" }),
      story("Flood malformed", { date: "2026-12-99" }),
      story("Flood future", { date: "2028-01-02T12:01:00Z" }),
    ] });
    const rows = [...archive.recent(HOUR, "English")];
    assert.deepEqual(rows.map((a) => a.publishedAt), [Date.parse("2025-12-24T20:00:03Z"), undefined, undefined, undefined]);
    const found = archive.search({ q: "flood", timespan: "1h", country: null })!.articles;
    assert.equal(found.length, 4);
    assert.ok(found.every((a) => a.seenAt === NOW - 10 * MINUTE && !a.publishedAt));
  });

  it("only trusts a recent whole-minute RSS channel time, including when the server ignores Range", async () => {
    const valid = new Date(NOW - 2 * MINUTE).toUTCString();
    const query = (text: string) => announcedFile(NOW, async (input, options) => {
      assert.equal(input, "https://data.gdeltproject.org/gdeltv3/gal/feed.rss");
      assert.equal(options?.redirect, "error");
      assert.equal(new Headers(options?.headers).get("Range"), "bytes=0-2047");
      return new Response(`<rss><channel>${text}</channel></rss>`);
    });
    assert.equal(await query(`<lastBuildDate>${valid}</lastBuildDate>`), NOW - 2 * MINUTE);
    for (const date of [new Date(NOW - HOUR), new Date(NOW + MINUTE), new Date(NOW - 1000)]) {
      assert.equal(await query(`<lastBuildDate>${date.toUTCString()}</lastBuildDate>`), null);
    }
    assert.equal(await query(`<item><lastBuildDate>${valid}</lastBuildDate>`), null);
    assert.equal(await query(`${"_".repeat(3000)}<lastBuildDate>${valid}</lastBuildDate>`), null);
    assert.equal(await announcedFile(NOW, async () => { throw new Error("unavailable"); }), null);
  });

  it("discovers an unusual minute, remembers a temporarily missing batch and retries past a cached 404", async () => {
    const files: Record<string, object[]> = {};
    const { updater, asked, advance, find } = await setUp(files, 1);
    const time = NOW - 7 * MINUTE;
    assert.ok(!asked.includes("202601021203"));
    await updater.update(time);
    assert.ok(asked.includes("202601021203"));
    advance(55 * MINUTE);
    files["202601021203"] = [story("New flood")];
    await updater.update();
    assert.deepEqual(find("flood", "7d"), ["New flood"]);
    asked.length = 0;
    await updater.update();
    assert.ok(!asked.includes("202601021203"));
  });

  it("delays speculative requests for the newest files until they are announced or the grace period passes", async () => {
    const { updater, asked, advance } = await setUp({}, 1);
    advance(7 * MINUTE);
    asked.length = 0;
    await updater.update();
    assert.ok(!asked.includes("202601021216") && !asked.includes("202601021217"));
    await updater.update(NOW + 6 * MINUTE);
    assert.ok(asked.includes("202601021216") && !asked.includes("202601021217"));
    advance(4 * MINUTE);
    await updater.update();
    assert.ok(asked.includes("202601021217"));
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

  it("uses embedded metadata for announced delays and replaces the index when the regular file arrives", async () => {
    const at = NOW - 7 * MINUTE;
    const name = "202601021203";
    const gemg = { ...story("Local flood story"), lang: "ENGLISH", date: "2022-01-02T10:02:00Z",
      metatags: [
        { key: "og:title", value: "Local rainfall triggers flooding" },
        { key: "description", value: "Several roads have closed after water levels rose by the river." },
        { key: "article:published_time", value: "2026-01-02T11:30:00+01:00" },
        { key: "og:image", value: "https://news.example.com/view.jpg" },
        { key: "og:url", value: "https://wrong.test/" }, null,
      ], jsonld: ["ignored tracking data"] };
    const files: Record<string, object[]> = { [name]: BROKEN };
    const { archive, updater, secondary, told, find, store, advance } = await setUp(files, 1, { [name]: [gemg, gemg] });
    assert.deepEqual(find("rainfall"), []);
    await updater.update(at);
    assert.deepEqual(find("rainfall"), ["Local rainfall triggers flooding"]);
    const [result] = [...archive.recent(HOUR, "English")];
    assert.equal(result?.url, gemg.url);
    assert.equal(result?.country, "France");
    assert.equal(result?.publishedAt, Date.parse("2026-01-02T10:30:00Z"));
    assert.equal(result?.image, "https://news.example.com/view.jpg");
    assert.match(result?.summary ?? "", /roads/);
    assert.equal(told.at(-1)?.latestFile, at);
    assert.equal(told.at(-1)?.metadataBatches, 1);
    assert.deepEqual([...store.metadataFiles()], [at]);
    advance(2 * HOUR);
    await updater.update();
    assert.deepEqual(find("rainfall"), ["Local rainfall triggers flooding"]);
    files[name] = [];
    await updater.update();
    assert.deepEqual(find("rainfall"), ["Local rainfall triggers flooding"]);
    files[name] = [story("Revised flood bulletin", { url: gemg.url })];
    await updater.update();
    assert.equal(told.at(-1)?.metadataBatches, 0);
    assert.equal(secondary.filter((time) => time === name).length, 1);
    assert.deepEqual(find("rainfall"), []);
    assert.deepEqual(find("flood"), ["Revised flood bulletin"]);
    assert.deepEqual([...store.metadataFiles()], []);
    assert.equal([...archive.recent(4 * HOUR, "English")][0]?.publishedAt, undefined);
  });

  it("recovers the first minute of a missed quarter once, and allows metadata downloads to be disabled", async () => {
    const at = NOW - 24 * MINUTE, name = "202601021146";
    const gemg = { ...story("Bronze sculpture unveiled"), lang: "ENGLISH", date: "2024-01-01T10:00:00Z" };
    const metadata = { [name]: [gemg] };
    const { store, find, secondary, updater, archive } = await setUp({}, 1, metadata);
    const before = secondary.slice();
    assert.ok(before.length <= 4);
    assert.ok(before.includes(name));
    assert.deepEqual(find("sculpture"), ["Bronze sculpture unveiled"]);
    assert.equal([...archive.recent(HOUR, "English")][0]?.publishedAt, undefined);
    await updater.update();
    assert.deepEqual(secondary, before);
    store.add(at, null);
    assert.deepEqual([...store.metadataFiles()], [at]);
    store.dropBefore(at + 1);
    assert.deepEqual(find("sculpture"), []);
    const off = await setUp({}, 1, metadata, false);
    await off.updater.update(at);
    assert.deepEqual(off.secondary, []);
    assert.deepEqual(off.find("sculpture"), []);
  });

  it("preserves provisional rows on restart and rolls back an incomplete replacement", () => {
    const folder = mkdtempSync(join(tmpdir(), "news-test-"));
    const path = join(folder, "news.db");
    const entry = { ...story("Initial flood bulletin"), summary: "", language: "English", country: "France" };
    let store = new Store(path);
    try {
      store.add(NOW, [entry], "gemg");
      store.close();
      store = new Store(path);
      assert.deepEqual([...store.metadataFiles()], [NOW]);
      const broken = { ...entry, title: "Faulty bulletin", domain: null! };
      assert.throws(() => store.add(NOW, [broken, { ...entry, title: "Partial bulletin" }]));
      assert.deepEqual([...store.recent(NOW - HOUR, "English")].map((a) => a.title), [entry.title]);
      assert.deepEqual([...store.metadataFiles()], [NOW]);
      store.add(NOW, [{ ...entry, title: "Updated bulletin" }]);
      store.add(NOW, [entry], "gemg");
      assert.deepEqual([...store.recent(NOW - HOUR, "English")].map((a) => a.title), ["Updated bulletin"]);
      assert.equal(store.metadataFiles().size, 0);
    } finally {
      store.close();
      rmSync(folder, { force: true, recursive: true });
    }
  });

  it("reopens old missing slots after a cached miss and persists the repair cooldown", async () => {
    const store = new Store(":memory:");
    const old = NOW - 3 * HOUR - 9 * MINUTE;
    for (const at of [old, old + MINUTE, old + 15 * MINUTE]) store.add(at, null);
    const attempts: string[] = [];
    const get = async (url: string) => {
      if (url.endsWith(".TXT")) return Buffer.from("example.com\tFR\tFrance\n");
      if (!url.includes("2026010209")) return null;
      attempts.push(url);
      if (url.endsWith("090100.gal.json.gz")) return gzipSync(JSON.stringify(story("Delayed regular edition")));
      if (url.endsWith("090200.gemg.json.gz")) return gzipSync(JSON.stringify(story("Delayed metadata edition", { lang: "ENGLISH" })));
      return null;
    };
    const updates: Status[] = [];
    const restart = () => new Updater(store, 1, (status) => updates.push(status), get, () => NOW, () => {}, true);
    await restart().update();
    assert.equal(updates.at(-1)?.added, true);
    assert.equal(store.missingFiles().includes(old), false);
    assert.ok(store.metadataFiles().has(old + MINUTE));
    assert.equal([...store.recent(NOW - 5 * HOUR, "English")].length, 2);
    assert.ok(attempts.some((u) => u.endsWith("091600.gemg.json.gz")));
    attempts.length = 0;
    await restart().update();
    assert.ok(!attempts.some((u) => u.endsWith("091600.gal.json.gz")));
    assert.deepEqual(store.articleFiles(0), [old + MINUTE, old]);
    store.close();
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
