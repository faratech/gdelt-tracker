import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { csvField, fileName, toCsv } from "../src/client/export.ts";
import { filtered, sorted, type State } from "../src/client/state.ts";
import { toBins } from "../src/client/timeline.ts";
import { httpGet } from "../src/server/httpGet.ts";
import { RateLimiter } from "../src/server/rateLimit.ts";
import { relevance } from "../src/server/relevance.ts";
import { Cache } from "../src/server/cache.ts";
import { findCountry } from "../src/shared/countries.ts";
import { buildGdeltQuery, keywordProblem, paramsFromQuery, queryFromParams } from "../src/shared/query.ts";
import { ageBand, formatAge, HOUR, MINUTE, parseSeenDate, TIMESPANS, type Timespan } from "../src/shared/time.ts";
import type { Article } from "../src/shared/types.ts";

const NOW = Date.UTC(2025, 5, 10, 12, 7);
const article = (extra: Partial<Article> = {}): Article => ({
  url: "https://example.com/",
  title: "Story",
  seenAt: NOW - HOUR,
  image: null,
  domain: "example.com",
  language: "English",
  country: "France",
  relevance: 5,
  ...extra,
});

describe("queries", () => {
  it("quotes plain text and passes operators through", () => {
    const base = { timespan: "24h", country: null } as const;
    assert.equal(buildGdeltQuery({ q: " climate  change ", ...base }), '"climate change"');
    assert.equal(buildGdeltQuery({ q: "(a OR b)", ...base }), "(a OR b)");
  });

  it("explains unusable search terms", () => {
    assert.equal(keywordProblem("flood"), null);
    assert.equal(keywordProblem("洪水"), null);
    for (const bad of ["", "   ", "!!!", 'a "b', "a\0b", "x".repeat(201)]) assert.ok(keywordProblem(bad), bad);
  });

  it("round-trips share links and ignores nonsense in them", () => {
    const query = queryFromParams(new URLSearchParams("q=flood&timespan=7d&country=South+Korea"));
    assert.equal(paramsFromQuery(query).toString(), "q=flood&timespan=7d&country=South+Korea");
    const fallback = queryFromParams(new URLSearchParams("timespan=toString&country=Atlantis"));
    assert.deepEqual(fallback, { q: "earthquake", timespan: "24h", country: null });
  });
});

it("finds countries under the names GDELT uses", () => {
  for (const name of ["South Korea", "Ecuador", "Venezuela", "Vietnam", "Slovakia", "Macedonia", "Cote dIvoire"]) {
    assert.ok(findCountry(name), name);
  }
  assert.equal(findCountry("constructor"), undefined);
  assert.equal(findCountry(""), undefined);
});

describe("time", () => {
  it("parses GDELT dates and rejects others", () => {
    assert.equal(parseSeenDate("20250131T154500Z"), Date.UTC(2025, 0, 31, 15, 45));
    assert.equal(parseSeenDate("20251331T154500Z"), null);
    assert.equal(parseSeenDate(undefined), null);
  });

  it("describes ages, never below zero", () => {
    assert.equal(formatAge(NOW + 5 * MINUTE, NOW), "Just now");
    assert.equal(formatAge(NOW - HOUR, NOW), "1 hour ago");
    assert.equal(ageBand(NOW - 59 * MINUTE, NOW), "new");
    assert.equal(ageBand(NOW - 5 * HOUR, NOW), "recent");
    assert.equal(ageBand(null, NOW), "older");
  });

  it("puts every article of each period in a bar", () => {
    for (const timespan of Object.keys(TIMESPANS) as Timespan[]) {
      const span = TIMESPANS[timespan].ms;
      const articles = [0, 0.3, 0.6, 1].map((share) => article({ seenAt: NOW - span * share }));
      const bins = toBins(articles, timespan, NOW);
      assert.equal(bins.reduce((sum, b) => sum + b.count, 0), 4, timespan);
      assert.ok(bins.length <= 50);
    }
  });
});

it("scores headlines by how much of the search they contain", () => {
  assert.equal(relevance("Climate change talks", "climate change"), 10);
  assert.equal(relevance("Change in the climate", "climate change"), 8);
  assert.equal(relevance("Climate talks", "climate change"), 4);
  assert.equal(relevance("Sismo en México", "mexico"), 10);
  assert.equal(relevance("Bushfire spreads", '("wild fire" OR bushfire)'), 5);
});

it("filters and sorts without changing the loaded data", () => {
  const list = [
    article({ country: "", relevance: 9, seenAt: 1 }),
    article({ country: "Peru", relevance: 2, seenAt: 3 }),
    article({ country: "Chile", relevance: 2, seenAt: 2, language: "Spanish" }),
  ];
  const state = {
    data: { articles: list },
    country: "Peru",
    language: null,
    range: { from: 2, to: 4 },
  } as unknown as State;
  assert.deepEqual(filtered(state).map((a) => a.country), ["Peru"]);
  assert.deepEqual(filtered(state, "country").map((a) => a.country), ["Peru", "Chile"]);
  assert.deepEqual(sorted(list, "country").map((a) => a.country), ["Chile", "Peru", ""]);
  assert.deepEqual(sorted(list, "relevance").map((a) => a.seenAt), [1, 3, 2]);
  assert.equal(list[0]?.country, "");
});

describe("export", () => {
  it("escapes CSV and disarms formulas", () => {
    assert.equal(csvField('say "hi", ok'), '"say ""hi"", ok"');
    assert.equal(csvField("=1+1"), "'=1+1");
    assert.equal(csvField(null), "");
    assert.match(toCsv([{ ...article(), titleEnglish: "=Tale" }]), /^\ufefftitle,titleEnglish,url,.*\r\nStory,'=Tale,/);
  });

  it("makes safe file names", () => {
    assert.equal(fileName("../Climate change?", "24h", "csv"), "gdelt-climate-change-24h.csv");
    assert.equal(fileName("!!", "1h", "json"), "gdelt-search-1h.json");
  });
});

it("limits requests per client and window", () => {
  let now = 0;
  const limiter = new RateLimiter(2, MINUTE, () => now);
  assert.deepEqual([limiter.hit("a"), limiter.hit("a"), limiter.hit("a"), limiter.hit("b")], [0, 0, 60, 0]);
  now = MINUTE;
  assert.equal(limiter.hit("a"), 0);
});

it("drops the least recently used cache entry", () => {
  const cache = new Cache<number>(2, () => 0);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.get("a", 1);
  cache.set("c", 3);
  assert.deepEqual([cache.get("a", 1), cache.get("b", 1), cache.get("c", 1)], [1, undefined, 3]);
});

it("httpGet reads replies and stops waiting after its timeout", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/ok") res.writeHead(429).end("søk");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  assert.deepEqual(await httpGet(new URL(`http://127.0.0.1:${port}/ok`), 1000), { status: 429, body: "søk" });
  await assert.rejects(httpGet(new URL(`http://127.0.0.1:${port}/hang`), 100), /no reply within 0.1 s/);
  server.closeAllConnections();
  server.close();
});
