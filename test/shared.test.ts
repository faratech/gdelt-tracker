import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { csvField, fileName, toCsv } from "../src/client/export.ts";
import { newArticles } from "../src/client/loader.ts";
import { toBins } from "../src/client/marks.ts";
import { middleOf, middles, sunAt, toPlaces } from "../src/shared/places.ts";
import { look, passes, sameStory, type State } from "../src/client/state.ts";
import { globeShapes } from "../scripts/land.ts";
import { isPlaceless } from "../src/server/gdelt.ts";
import { httpGet } from "../src/server/httpGet.ts";
import { RateLimiter } from "../src/server/rateLimit.ts";
import { relevance } from "../src/server/relevance.ts";
import { Cache } from "../src/server/cache.ts";
import { COUNTRIES, findCountry } from "../src/shared/countries.ts";
import { buildGdeltQuery, keywordProblem, paramsFromQuery, queryFromParams } from "../src/shared/query.ts";
import { toStory } from "../src/shared/stories.ts";
import { ageBand, formatAge, HOUR, MINUTE, parseSeenDate, TIMESPANS, type Timespan } from "../src/shared/time.ts";
import type { Article } from "../src/shared/types.ts";

const NOW = Date.UTC(2025, 5, 10, 12, 7);
const article = (extra: Partial<Article> = {}): Article => ({
  url: "https://example.com/",
  summary: "", title: "Story",
  seenAt: NOW - HOUR,
  image: null,
  domain: "example.com",
  language: "English",
  country: "France",
  relevance: 5,
  ...extra,
});

describe("queries", () => {
  it("asks for all words in any order, and passes operators through", () => {
    const base = { timespan: "24h", country: null } as const;
    assert.equal(buildGdeltQuery({ q: " climate  change ", ...base }), 'climate change');
    assert.equal(buildGdeltQuery({ q: "covid-19 in the city -vaccine", ...base }), '"covid-19" city -vaccine');
    assert.equal(buildGdeltQuery({ q: "flood OR fire", ...base }), "(flood OR fire)");
    assert.equal(buildGdeltQuery({ q: "uk  economy", ...base }), '"uk economy"', "GDELT takes short words only in a phrase");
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
      const bins = toBins(articles, { from: NOW - span, to: NOW }, 48);
      assert.equal(bins.reduce((sum, b) => sum + b.count, 0), 4, timespan);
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

describe("the stories", () => {
  const list = [
    article({ url: "a", country: "", relevance: 9, seenAt: NOW - 9 * HOUR }),
    article({ url: "b", country: "Peru", relevance: 2, seenAt: NOW - HOUR }),
    article({ url: "c", country: "Chile", relevance: 2, seenAt: NOW - 5 * HOUR, language: "Spanish" }),
  ];
  const wide = toStory(["w", "x", "y"].map((name, i) => article({ url: name, title: `Storm ${name}`, domain: name, country: "Mali", relevance: 0, seenAt: NOW - (8 + i) * HOUR })));
  wide.key = "wide";
  const state = (extra: Partial<State> = {}): State =>
    ({
      view: "search", query: { q: "a", timespan: "24h", country: null }, data: { fetchedAt: NOW }, stories: [...list.map((a) => toStory([a])), wide],
      kept: [], hours: 12, country: null, language: null, at: null, playing: null, focus: null, hover: null, tab: "top", read: { gained: () => null }, hideRead: false, rank: "covered", ...extra,
    }) as State;
  const leads = (extra: Partial<State>): string[] => look(state(extra), NOW).ranked.map((s) => s.seen[0]?.url ?? "");

  it("are ordered as asked", () => {
    assert.deepEqual(leads({}), ["w", "b", "c", "a"]);
    assert.deepEqual(leads({ rank: "newest" }), ["b", "c", "w", "a"]);
    assert.deepEqual(leads({ rank: "relevance" }), ["a", "b", "c", "w"]);
    assert.deepEqual(leads({ rank: "rising" }), ["b"], "only those with a report in the last sixth of the period");
  });

  it("are filtered, and a filter can be left out", () => {
    assert.deepEqual(leads({ country: "Peru" }), ["b"]);
    assert.deepEqual(leads({ language: "Spanish" }), ["c"]);
    assert.deepEqual(list.filter(passes(state({ country: "Peru", language: "English" }), "country")).map((a) => a.url), ["a", "b"]);
  });

  it("show only what was known at an earlier time", () => {
    const moment = look(state({ at: NOW - 8.5 * HOUR }), NOW);
    assert.deepEqual(moment.ranked.map((s) => [s.seen[0]?.url, s.outlets]), [["x", 2], ["a", 1]]);
    assert.equal(moment.now, NOW - 8.5 * HOUR);
    const early = look(state({ at: NOW - 11 * HOUR, focus: "wide" }), NOW);
    assert.deepEqual([early.ranked.length, early.focus?.story.key, early.focus?.outlets], [0, "wide", 0], "stays with the chosen story");
  });

  it("can be pointed at without being chosen", () => {
    assert.equal(look(state({ view: "home" }), NOW).focus, null);
    const moment = look(state({ hover: "wide" }), NOW);
    assert.deepEqual([moment.focus, moment.shown?.story.key], [null, "wide"]);
  });

  it("can be hidden once read, until they gain reports", () => {
    const gained = (articles: Article[]) => (articles.length === 3 ? 0 : articles[0]?.url === "b" ? 2 : null);
    const moment = look(state({ hideRead: true, read: { gained } as unknown as State["read"] }), NOW);
    assert.deepEqual([moment.ranked.length, moment.listed.length], [4, 3]);
    assert.equal(moment.listed[0]?.gained, 2);
  });

  it("can be saved, and pick up later reports", () => {
    const old = toStory([article({ url: "x" })]);
    assert.equal(sameStory([wide], old), wide);
    const [kept] = look(state({ view: "home", tab: "saved", kept: [old] }), NOW).ranked;
    assert.equal(kept?.outlets, 3);
    const gone = look(state({ view: "home", tab: "saved", kept: [toStory([article({ url: "gone", seenAt: NOW - 90 * HOUR })])] }), NOW);
    assert.equal(gone.ranked.length, 1);
    assert.equal(gone.period.from, NOW - 90 * HOUR, "the chart reaches back to it");
  });
});

it("draws every country on the globe, inside its own borders", async () => {
  const { countries, borders } = await globeShapes();
  const drawn = new Map(countries.map(([name, middle, dots]) => [name, { middle, dots }]));
  assert.deepEqual(COUNTRIES.filter((c) => !drawn.has(c.name)).map((c) => c.name), []);
  const [west = 0, north = 0] = drawn.get("United States")?.middle ?? [];
  assert.ok(Math.abs(west + 980) < 30 && Math.abs(north - 395) < 20, "not pulled towards Alaska");
  const france = drawn.get("France")?.dots ?? [];
  assert.ok(france.every((v, i) => i % 2 === 1 || v > -60), "French Guiana is not lit up with France");
  assert.ok((drawn.get("Taiwan")?.dots.length ?? 0) > 6);
  assert.ok(borders.length > 150);
});

it("does not trust the place names of a syndicated network", () => {
  assert.ok(isPlaceless("https://www.kenyastar.com/news/278812345/some-headline"));
  for (const url of ["https://www.the-star.co.ke/news/2025-01-01-story/", "https://www.bbc.com/news/278812345", "https://a.com/news/278812/some-headline"]) assert.ok(!isPlaceless(url), url);
});

describe("the globe", () => {
  it("counts outlets and reports by country, and those without one", () => {
    const { places, unplaced } = toPlaces([article(), article({ country: "Peru" }), article({ country: "Peru", domain: "other.pe" }), article({ seenAt: NOW }), article(), article({ country: "" })]);
    assert.deepEqual(places.map((p) => [p.name, p.outlets, p.reports, p.newest]), [["Peru", 2, 2, NOW - HOUR], ["France", 1, 3, NOW]]);
    assert.equal(unplaced, 1);
  });

  it("faces where most reports are", () => {
    const place = (name: string, outlets: number) => ({ name, outlets, reports: outlets, newest: NOW });
    middles.set("United States", [-98, 39.5]);
    const facing = middleOf([place("United States", 120), place("Japan", 1)]);
    assert.ok(facing && Math.abs(facing.lng + 98) < 5, String(facing?.lng));
    assert.equal(middleOf([]), null);
  });

  it("is lit from where the sun is", () => {
    const noon = sunAt(Date.UTC(2025, 5, 21, 12));
    assert.equal(noon.lng, 0);
    assert.ok(Math.abs(noon.lat - 23.4) < 0.2);
    assert.ok(sunAt(Date.UTC(2025, 11, 21, 18)).lat < -23);
  });
});

it("finds articles that are not on the page yet", () => {
  const known = [article({ url: "a", title: "Flood" })];
  const latest = [article({ url: "a", title: "Flood!" }), article({ url: "b", title: "FLOOD" }), article({ url: "c", title: "Fire" })];
  assert.deepEqual(newArticles(known, latest).map((a) => a.url), ["c"]);
});

describe("export", () => {
  it("escapes CSV and disarms formulas", () => {
    assert.equal(csvField('say "hi", ok'), '"say ""hi"", ok"');
    assert.equal(csvField("=1+1"), "'=1+1");
    assert.equal(csvField(null), "");
    assert.match(toCsv([{ ...article(), titleEnglish: "=Tale", story: "Story" }]), /^\ufefftitle,titleEnglish,summary,url,.*\r\nStory,'=Tale,,/);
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
