import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GdeltClient, NewsError, parseArticleList, tidyTitle, type GdeltOptions } from "../src/server/gdelt.ts";
import type { Reply } from "../src/server/httpGet.ts";
import { findCountry } from "../src/shared/countries.ts";
import type { SearchQuery } from "../src/shared/query.ts";
import { MINUTE } from "../src/shared/time.ts";

const query = (q = "flood", country: string | null = null): SearchQuery => ({
  q,
  timespan: "24h",
  country: findCountry(country) ?? null,
});
const article = (n: number, extra = {}) => ({
  url: `https://example.com/${n}`,
  title: `Flood story ${n}`,
  seendate: "20250131T120000Z",
  socialimage: "",
  domain: "example.com",
  language: "English",
  sourcecountry: "France",
  ...extra,
});
const ok = (...articles: object[]) => (): Reply => ({ status: 200, body: JSON.stringify({ articles }) });
const status = (code: number) => (): Reply => ({ status: code, body: "no" });
const dropped = (): Reply => {
  throw new Error("read ECONNRESET");
};

/** A client with a fake clock and a scripted GDELT. The last reply repeats. */
function setUp(replies: (() => Reply)[], options: Partial<GdeltOptions> = {}) {
  let time = 1_000_000_000;
  const calls: { at: number; url: URL }[] = [];
  const client = new GdeltClient({
    baseUrl: "https://gdelt.test/doc",
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    log: () => undefined,
    get: async (url) => {
      calls.push({ at: time, url });
      time += 1000;
      const reply = replies[Math.min(calls.length, replies.length) - 1];
      assert.ok(reply);
      return reply();
    },
    ...options,
  });
  return { client, calls, advance: (ms: number) => (time += ms) };
}

const failsWith = (code: string) => (error: unknown) => error instanceof NewsError && error.code === code;

describe("GdeltClient", () => {
  it("sends the country filter to GDELT", async () => {
    const { client, calls } = setUp([ok()]);
    await client.search(query("flood", "South Korea"));
    assert.equal(calls[0]?.url.searchParams.get("query"), 'flood sourcecountry:KS');
  });

  it("answers repeats from the cache for 15 minutes", async () => {
    const { client, calls, advance } = setUp([ok(article(1))]);
    await client.search(query());
    advance(14 * MINUTE);
    await client.search(query("  FLOOD "));
    assert.equal(calls.length, 1);
    advance(2 * MINUTE);
    await client.search(query());
    assert.equal(calls.length, 2);
  });

  it("narrows a complete wider search instead of asking again", async () => {
    const at = (n: number, seendate: string, sourcecountry: string) => article(n, { seendate, sourcecountry });
    const now = 1_000_000_000;
    const stamp = (ago: number) => new Date(now - ago).toISOString().replace(/[-:]|\.\d+/g, "");
    const { client, calls } = setUp([ok(at(1, stamp(0), "France"), at(2, stamp(0), "Spain"), at(3, stamp(120 * MINUTE), "France"))]);
    await client.search(query());
    const result = await client.search({ ...query("flood", "France"), timespan: "1h" });
    assert.deepEqual(result.articles.map((a) => a.url), ["https://example.com/1"]);
    assert.equal(calls.length, 1);
  });

  it("ages reports out of cached and narrowed rolling queries while keeping the wider copy", async () => {
    const time = 1_000_000_000;
    const almostOld = new Date(time - 59 * MINUTE).toISOString().replace(/[-:]|\.\d+/g, "");
    const hour = { ...query(), timespan: "1h" as const };
    const { client, advance } = setUp([ok(article(1, { seendate: almostOld }))]);
    assert.equal((await client.search(hour)).articles.length, 1);
    await client.search(query());
    advance(2 * MINUTE);
    assert.equal(client.cached(hour)?.articles.length, 0);
    assert.equal(client.cached({ ...hour, country: findCountry("France") ?? null })?.articles.length, 0);
    assert.equal(client.cached(query())?.articles.length, 1);
  });

  it("gives up a search nobody waits for, so the next one does not queue behind it", async () => {
    const asked: string[] = [];
    const { client } = setUp([], {
      get: (url) => {
        asked.push(url.searchParams.get("query") ?? "");
        return asked.length === 1 ? new Promise(() => undefined) : Promise.resolve(ok(article(1))());
      },
    });
    const left = new AbortController();
    const first = client.search(query("old"), false, left.signal);
    const refused = assert.rejects(first);
    await new Promise((r) => setTimeout(r, 5));
    const second = client.search(query("new"));
    left.abort();
    await refused;
    assert.equal((await second).articles.length, 1);
    assert.deepEqual(asked, ["old", "new"]);
  });

  it("keeps a search going while anyone still waits for it", async () => {
    let answer: (reply: Reply) => void = () => undefined;
    const { client } = setUp([], { get: () => new Promise((resolve) => (answer = resolve)) });
    const left = new AbortController();
    const [first, second] = [client.search(query(), false, left.signal), client.search(query())];
    await new Promise((r) => setTimeout(r, 5));
    left.abort();
    answer(ok(article(1))());
    assert.equal((await second).articles.length, 1);
    await first;
  });

  it("lets a refresh ask again after two minutes, not before", async () => {
    const { client, calls, advance } = setUp([ok(article(1))]);
    await client.search(query());
    await client.search(query(), true);
    assert.equal(calls.length, 1);
    advance(3 * MINUTE);
    await client.search(query(), true);
    assert.equal(calls.length, 2);
  });

  it("shares one request between identical simultaneous searches", async () => {
    const { client, calls } = setUp([ok(article(1))]);
    await Promise.all([client.search(query()), client.search(query()), client.search(query())]);
    assert.equal(calls.length, 1);
  });

  it("keeps different searches more than 5 seconds apart", async () => {
    const { client, calls } = setUp([ok(article(1))]);
    await Promise.all(["a1", "b2", "c3"].map((q) => client.search(query(q))));
    const gaps = calls.slice(1).map((c, i) => c.at - (calls[i]?.at ?? 0));
    assert.equal(gaps.length, 2);
    assert.ok(gaps.every((gap) => gap > 5000), String(gaps));
  });

  it("retries after a 429 and a dropped connection", async () => {
    const { client, calls } = setUp([status(429), dropped, ok(article(1))]);
    const result = await client.search(query());
    assert.equal(result.articles.length, 1);
    assert.equal(calls.length, 3);
  });

  it("gives up within the deadline and says why", async () => {
    const busy = setUp([status(429)]);
    await assert.rejects(busy.client.search(query()), failsWith("upstream_busy"));
    const down = setUp([dropped]);
    await assert.rejects(down.client.search(query()), failsWith("upstream_failed"));
    assert.ok(busy.calls.length >= 3 && (busy.calls.at(-1)?.at ?? 0) - (busy.calls[0]?.at ?? 0) <= 60_000);
  });

  it("falls back to an earlier answer, marked stale", async () => {
    const { client, advance } = setUp([ok(article(1)), status(429)]);
    const first = await client.search(query());
    advance(60 * MINUTE);
    const second = await client.search(query());
    assert.equal(second.stale, true);
    assert.equal(second.fetchedAt, first.fetchedAt);
  });

  it("refuses new searches when the queue is full", async () => {
    const { client } = setUp([ok(article(1))], { maxQueued: 2 });
    const results = await Promise.allSettled(["a1", "b2", "c3"].map((q) => client.search(query(q))));
    assert.deepEqual(results.map((r) => r.status), ["fulfilled", "fulfilled", "rejected"]);
    await client.search(query("d4"));
  });

  it("does not retry a search GDELT rejects", async () => {
    const { client, calls } = setUp([() => ({ status: 200, body: "Your search contained a keyword that was too short." })]);
    await assert.rejects(client.search(query()), failsWith("bad_request"));
    assert.equal(calls.length, 1);
  });
});

describe("parseArticleList", () => {
  it("cleans, de-duplicates and scores articles", () => {
    const body = JSON.stringify({
      articles: [
        article(1, { title: "Flood hits town" }),
        article(1),
        article(2, { title: "FLOOD HITS TOWN" }),
        article(3, { url: "javascript:alert(1)" }),
        article(4, { title: "", seendate: "soon", socialimage: "javascript:x" }),
      ],
    });
    const { list, received } = parseArticleList(body, "flood");
    assert.equal(received, 5);
    assert.deepEqual(list.map((a) => a.title), ["Flood hits town", "Untitled article"]);
    assert.equal(list[0]?.relevance, 10);
    assert.equal(list[0]?.seenAt, Date.UTC(2025, 0, 31, 12));
    assert.equal(list[1]?.seenAt, null);
    assert.equal(list[1]?.image, null);
  });

  it("treats an empty reply as no results", () => {
    assert.deepEqual(parseArticleList("{}", "x").list, []);
    assert.deepEqual(parseArticleList("  ", "x").list, []);
  });

  it("repairs control characters and stray backslashes", () => {
    const { list } = parseArticleList('{"articles":[{"url":"https://a.test/","title":"A\tB \\q C"}]}', "x");
    assert.equal(list[0]?.title, "A B \\q C");
  });
});

it("tidyTitle removes GDELT's spacing around punctuation", () => {
  assert.equal(tidyTitle("2 . 7 - magnitude quake , says USGS"), "2.7 - magnitude quake, says USGS");
  assert.equal(tidyTitle("Why ? ( video )"), "Why? (video)");
  assert.equal(tidyTitle(" ¡ Se congelan ! "), "¡Se congelan!");
});
