import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { Archive, countryOf } from "../src/server/archive.ts";
import { findCountry } from "../src/shared/countries.ts";
import { DAY, HOUR, type Timespan } from "../src/shared/time.ts";

const NOW = Date.parse("2026-01-02T12:10:00Z");
const story = (title: string, extra = {}) => ({
  url: `https://news.example.com/${encodeURIComponent(title)}`, domain: "news.example.com", title,
  image: "", desc: "", lang: "en", ...extra,
});

/** An archive holding these files, given by the time in their name. */
async function setUp(files: Record<string, object[]>) {
  let now = NOW;
  const asked: string[] = [];
  const archive = new Archive(
    async (url) => {
      if (url.endsWith(".TXT")) return Buffer.from("example.com\tFR\tFrance\n");
      const name = /(\d{12})00\.gal/.exec(url)?.[1] ?? "";
      asked.push(name);
      const lines = files[name];
      return lines ? gzipSync(lines.map((l) => JSON.stringify(l)).join("\n")) : null;
    },
    () => now,
    () => undefined,
  );
  await archive.start();
  const find = (q: string, timespan: Timespan = "24h", country?: string) =>
    archive.search({ q, timespan, country: findCountry(country) ?? null })?.articles.map((a) => a.title);
  return { archive, asked, find, advance: (ms: number) => (now += ms) };
}

describe("Archive", () => {
  it("finds whole words in headlines and summaries, newest first", async () => {
    const { find } = await setUp({
      "202601021201": [story("Award season"), story("War ends")],
      "202601020902": [story("Peace talks", { desc: "The WAR may end" }), story("Two wars, one city"), story("Warsaw")],
    });
    assert.deepEqual(find("war"), ["War ends", "Peace talks", "Two wars, one city"]);
    assert.deepEqual(find("war", "1h"), ["War ends"]);
    assert.deepEqual(find("one  city"), ["Two wars, one city"]);
    assert.deepEqual(find("peace"), ["Peace talks"]);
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
      url: "https://news.example.com/Flood", title: "Flood", seenAt: Date.parse("2026-01-02T12:00:00Z"), image: null,
      domain: "news.example.com", language: "Chinese", country: "France", relevance: 10,
    }]);
  });

  it("filters by country, and leaves operators to GDELT", async () => {
    const { find } = await setUp({ "202601021201": [story("Flood here"), story("Flood there", { domain: "a.co.uk" })] });
    assert.deepEqual(find("flood", "24h", "France"), ["Flood here"]);
    assert.deepEqual(find("flood", "24h", "United Kingdom"), ["Flood there"]);
    assert.equal(find("(flood OR storm)"), undefined);
  });

  it("gives the newest matches when there are too many, and says so", async () => {
    const many = Array.from({ length: 2100 }, (_, i) => story(`Flood ${i}`));
    const { archive } = await setUp({ "202601021201": [story("Flood now")], "202601020901": many });
    const found = archive.search({ q: "flood", timespan: "24h", country: null });
    assert.equal(found?.articles.length, 2000);
    assert.equal(found?.capped, true);
    assert.equal(found?.articles[0]?.title, "Flood now");
  });

  it("lists recent articles in one language, and says when new ones arrive", async () => {
    const files = {
      "202601021201": [story("New"), story("Neu", { lang: "de" }), story("Not German", { lang: "en" })],
      "202601020901": [story("Old")],
    };
    const { archive, asked } = await setUp(files);
    assert.deepEqual([...archive.recent(HOUR, "en")].map((a) => a.title), ["New", "Not German"]);
    let told = 0;
    archive.onArticles = () => told++;
    await archive.update();
    assert.equal(told, 0);
    Object.assign(files, { "202601021202": [story("Late")] });
    await archive.update();
    assert.equal(told, 1);
    assert.ok(asked.length > 0);
  });

  it("asks again only for files that may still come, and forgets old ones", async () => {
    const files: Record<string, object[]> = { "202601020001": [story("Old flood")] };
    const { archive, asked, find, advance } = await setUp(files);
    assert.ok(asked.length > 180 && asked.length < 200);
    asked.length = 0;
    files["202601021201"] = [story("New flood")];
    await archive.update();
    assert.ok(asked.length <= 10, String(asked.length));
    assert.deepEqual(find("flood"), ["New flood", "Old flood"]);
    advance(DAY - HOUR);
    await archive.update();
    assert.deepEqual(find("flood"), ["New flood"]);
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
