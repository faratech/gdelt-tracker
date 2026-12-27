import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { candidates, collectEvidence, editionKey } from "../src/server/desk/evidence.ts";
import { extractReading, noText } from "../src/server/desk/extract.ts";
import { isPublicAddress, publication, Publishers, type LoadPage } from "../src/server/desk/publisher.ts";
import type { Article } from "../src/shared/types.ts";

const title = "Harbour ferry reopens after council repairs bridge";
const start = "The council reopened the bridge across the harbour this morning. Ferry passengers can now board through the original gate. Officials said the work had been completed in time for the beginning of the summer schedule.";
const middle = "A small number of passengers waited on the quay for the first departure. Harbour workers had spent the night replacing bolts and railings damaged when a barge struck the bridge in a storm.";
const end = "The inspection team will return on Friday to examine the foundations of the harbour wall. A spokesman said sailors should continue to keep clear of the western channel until further notice.";
const html = `<!doctype html><html><head><title>${title}</title><meta property="article:published_time" content="2026-01-13T10:05:00Z"></head>
 <body><header><p>${middle}</p></header><article><h1>${title}</h1><p>${start}</p>
 <p>Sunday 27 December 2026 - 07:00am</p><p>Published on December 26, 2026 at 10:20 PM EST</p>
 <p>Published: 27 December 2026, 11:18 (UAE)1 min read</p>
 <p>Published Sun, Dec 27, 2026 · 03:57 PM</p>
 <p>Posted Sun 27 Dec 2026 at 12:41pmSun 27 Dec 2026 at 12:41pm, updated Sun 27 Dec 2026 at 3:41pmSun 27 Dec 2026 at 3:41pm</p>
 <p><strong><a href="/news/other">STOCKS DROP ON REPORT OF A NEW MARKET SLOWDOWN</a></strong></p>
 <nav><p>Navigation and links to other stories are never evidence.</p></nav>
 <p>${middle}</p><p>${middle}</p><aside><p>More headlines from an unrelated syndicated news site.</p></aside>
 <div class="related"><p>Unrelated content with links to read more articles.</p></div>
 <div hidden><p>Hidden text should never leave the parsing worker.</p></div>
 <p data-nosnippet>Private data that should stay outside the article.</p>
 <div aria-hidden="true"><p>This paragraph should not appear in the material.</p></div>
 <script>document.write("This is neither visible nor executable")</script>
 <p>${end}</p></article><footer><p>${end}</p></footer></body></html>`;
const record = (n: number, patch: Partial<Article> = {}): Article => ({
  title, url: `https://site${n}.com/harbour`, domain: `site${n}.com`, country: "Spain", language: "English",
  seenAt: 100_000 + n, summary: "", image: null, relevance: 0, ...patch,
});

describe("reading public publisher pages", () => {
  it("extracts the visible story in order, including its ending, and removes duplicated furniture", () => {
    assert.deepEqual(extractReading(html, title), { paragraphs: [start, middle, end], published: Date.parse("2026-01-13T10:05:00Z") });
    assert.equal(extractReading(html, "Northern rail strike forces city schools to close"), null);
    assert.equal(extractReading(`<title>${title}</title><p>${start}</p>`, title), null);
  });

  it("preserves reporting that begins with the date of an event", () => {
    const fact = "Sunday, Dec. 27, 2026 was the first day ferries ran again after the storm.";
    const doc = html.replace("</article>", `<p>${fact}</p></article>`);
    assert.ok(extractReading(doc, title)?.paragraphs.includes(fact));
  });

  it("reads pages laid out with a sidebar and still drops the sidebar and restricted elements", () => {
    const frame = `<title>${title}</title>
      <div class="main main--with-sidebar"><main class="main-content main-content--with-sidebar">
      <div class="article_body"><p>${start}</p><p>${middle}</p>
      <div class="sidebar"><p>Unrelated items from a completely different article that should be excluded.</p></div>
      <div class="page--has-sidebar paywall"><p>Protected material must never be used to complete a public article.</p></div>
      <p data-nosnippet>Other content explicitly withheld by this publisher.</p><p>${end}</p></div>
      </main></div>`;
    assert.deepEqual(extractReading(frame, title)?.paragraphs, [start, middle, end]);
    assert.equal(extractReading(frame.replace("main--with-sidebar", "main--sidebar"), title), null);
    assert.equal(extractReading(frame.replace("main-content--with-sidebar", "paywall--with-sidebar"), title), null);
    assert.equal(extractReading(frame.replace("<main", "<main hidden"), title), null);
    assert.equal(extractReading('<meta name="robots" content="noai">' + frame, title), null);
  });

  it("respects no-snippet directives, paywalls, access challenges, blocked AI input and size limits", () => {
    for (const signal of [
      '<meta name="robots" content="max-snippet:0">', '<meta name="GDELTTracker" content="noai">',
      '<meta itemprop="isAccessibleForFree" content="false">',
      '<script type="application/ld+json">{"isAccessibleForFree":false}</script>',
      "<div>Subscribe to continue reading</div>", "<h1>Access denied</h1>",
    ]) assert.equal(extractReading(html.replace("</body>", signal + "</body>"), title), null, signal);
    assert.equal(noText("googlebot: nosnippet, nofollow"), true);
    assert.equal(noText("index, follow"), false);
    assert.equal(extractReading(html + " ".repeat(3_000_001), title), null);
  });

  it("rejects local, special, ambiguous and credentialed destinations", () => {
    for (const url of [
      "file:///tmp/notice", "data:text/html,hello", "https://user:pass@news.com/article", "http://[::1]/story",
      "http://127.1/", "https://10.10.0.1/note", "https://news.test:8080/story", "https://service.local/x",
      "https://localhost/story", "https://a.internal/page", "https://paper.com./directory",
    ]) assert.equal(publication(url), null, url);
    assert.equal(publication("https://sports.paper.co.uk/report"), "paper.co.uk");
    for (const address of [
      "0.0.0.0", "localhost", "127.0.0.1", "169.254.169.254", "168.63.129.16", "192.168.1.2", "100.64.0.2", "172.16.1.3",
      "192.0.2.37", "10.0.0.4", "::1", "::ffff:7f00:1", "fe80::1", "fc00::1", "ff02::1", "2001:db8::1", "64:ff9b::a00:1",
    ]) assert.equal(isPublicAddress(address), false, address);
    assert.equal(isPublicAddress("93.184.216.34"), true);
    assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
  });

  it("uses HTTPS, checks robots on every origin and permits only same-site redirects", async () => {
    const hits: string[] = [];
    const load: LoadPage = async (url, rules) => {
      hits.push(url.href);
      if (rules) return { status: 404, body: "" };
      if (url.hostname === "paper.co.uk") return { status: 302, location: "https://news.paper.co.uk/new", body: "" };
      return { status: 200, body: html };
    };
    const reader = new Publishers(load);
    assert.deepEqual((await reader.read("http://paper.co.uk/old#note", title))?.paragraphs, [start, middle, end]);
    assert.deepEqual(hits, ["https://paper.co.uk/robots.txt", "https://paper.co.uk/old", "https://news.paper.co.uk/robots.txt", "https://news.paper.co.uk/new"]);
    for (const link of ["//someoneelse.com/path", "http://127.0.0.1/internal", "https://paper.co.uk:4321/path"]) {
      let calls = 0;
      const blocked = new Publishers(async (_, rules) => {
        calls++;
        return rules ? { status: 200, body: "" } : { status: 301, location: link, body: "" };
      });
      assert.equal(await blocked.read("https://paper.co.uk/old", title), null);
      assert.equal(calls, 2);
    }
  });

  it("does not fetch stories under a disallow, an AI exclusion, unavailable rules or a 429", async () => {
    for (const rule of [
      { status: 200, body: "User-agent: *\nDisallow: /news" },
      { status: 200, body: "User-agent: GDELTTracker\nDisallow: /" },
      { status: 200, body: "Content-Signal: search=yes,ai-input=no" },
      { status: 200, body: "<html>not a policy</html>" }, { status: 503, body: "" }, { status: 429, body: "" },
    ]) {
      const requests: boolean[] = [];
      const reader = new Publishers(async (_, robots) => { requests.push(robots); return rule; });
      assert.equal(await reader.read("https://example.com/news", title), null);
      assert.equal(await reader.read("https://example.com/news", title), null);
      assert.deepEqual(requests, [true]);
    }
  });
});

describe("selecting material for a story", () => {
  it("gives recent reporting a place, limits the pool and deduplicates sites and wire copies", async () => {
    const articles = Array.from({ length: 16 }, (_, i) => record(i));
    articles.push(record(17, { domain: "news.site15.com", url: "https://news.site15.com/new-bridge" }));
    const selected = candidates(articles);
    assert.equal(selected.length, 12);
    assert.equal(selected.filter((a) => a.domain.endsWith("site15.com")).length, 1);
    assert.ok(selected.some((a) => a.seenAt === 100_017 || a.seenAt === 100_014));
    assert.equal(editionKey(selected), editionKey(selected.toReversed()));
    assert.notEqual(editionKey(selected), editionKey(selected.slice(1)));
    const evidence = await collectEvidence(selected, async () => ({ paragraphs: [start, middle, end], published: null }));
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0]?.text, [start, middle, end].join("\n"));
    assert.equal(evidence[0]?.source.access, "article");
    assert.equal(await collectEvidence(selected, async () => null).then((x) => x.length), 0);
  });

  it("retains a related local report after a change of lead without linking through unrelated chains", () => {
    const lead = "Crowd crush at stadium before rapper show in Cameroon";
    const local = "Tiakola Yaoundé concert draws grieving families";
    const connection = "Fans killed in crowd crush at Cameroon stadium before Tiakola concert";
    const pool = [record(1, { title: local }), record(2, { title: connection }), record(3, { title: lead }),
      record(4, { title: lead }), record(5, { title: "Grieving families gather in Yaoundé for annual memorial" }),
      record(6, { title: "Promoters welcome new concert tour in London" })];
    assert.deepEqual(new Set(candidates(pool).map((r) => r.domain)),
      new Set(["site1.com", "site2.com", "site3.com", "site4.com"]));
    assert.deepEqual(new Set(candidates(pool.filter((a) => a.title !== connection)).map((a) => a.domain)),
      new Set(["site3.com", "site4.com"]));
  });

  it("tries later publishers on thin coverage and favors articles over supplementary headlines", async () => {
    const pool = candidates(Array.from({ length: 28 }, (_, i) => record(i)), 24);
    assert.equal(pool.length, 24);
    let count = 0;
    const evidence = await collectEvidence(pool, async (a) => {
      count++;
      if (a === pool[2]) return { paragraphs: [start, middle, end], published: null };
      if (a === pool[15]) return { paragraphs: ["The port authority published the schedule for this crossing. ".repeat(15)], published: null };
      return null;
    });
    assert.equal(count, 18);
    assert.deepEqual(evidence.map((e) => e.source.access), ["article", "article"]);
  });

  it("avoids counting a syndicated teaser or a location suffix as another account", async () => {
    const title = "Engineers approve a return to the old harbour crossing";
    const summary = "The passenger ferry can start operating again at the old wooden pier this weekend…";
    const pool = [
      record(1, { title, summary }),
      record(2, { title: title + " in Halifax" }),
      record(3, { title: "Service resumes after the safety inspection", summary }),
      record(4, { title: title + " in Nova Scotia", summary: "Local bus drivers have a new timetable for the stop by the wharf." }),
      record(5, { title: "Transit agency releases new schedule for harbour ferries" }),
    ];
    const evidence = await collectEvidence(pool, async (a) =>
      a === pool[0] ? { paragraphs: [start, middle, end], published: null } : null);
    assert.deepEqual(evidence.map((e) => e.source.domain), ["site1.com", "site4.com", "site5.com"]);
    assert.deepEqual(evidence.map((e) => e.source.access), ["article", "excerpt", "headline"]);
  });

  it("budgets long articles by paragraph and keeps short supplementary material labelled", async () => {
    const long = Array.from({ length: 340 }, (_, i) => `At station ${i}, the ferry manager said maintenance work has filled this local inspection report for another month.`);
    const notes = [
      record(1), record(2, { title: "Ferry passengers welcomed at harbour", summary: "The reopening brings passengers back to the old terminal." }),
      record(3, { title: "Harbour bridge access restored to all", summary: "An incomplete sentence ends with…" }),
    ];
    const evidence = await collectEvidence(notes, async (a) => a === notes[0] ? { paragraphs: [start, ...long, end], published: null } : null);
    assert.deepEqual(evidence.map((e) => e.source.access), ["passages", "excerpt", "headline"]);
    assert.ok(evidence[0]!.text.length <= 20_000);
    assert.ok(evidence[0]!.text.startsWith(start));
    assert.ok(evidence[0]!.text.endsWith(end));
    assert.equal(evidence[2]!.text, "");
    assert.ok(!JSON.stringify(evidence.map((e) => e.source)).includes(start));
  });
});
