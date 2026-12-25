import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DAY, HOUR } from "../src/shared/time.ts";
import type { Article } from "../src/shared/types.ts";
import { Days, dayPage, isDay } from "../src/server/dayPage.ts";
import { dayOf, endOf } from "../src/server/days.ts";
import { dailyFeed, storyFeed } from "../src/server/feed.ts";
import { Pages } from "../src/server/pages.ts";
import { previewOf } from "../src/server/preview.ts";
import { fillPage, Removals, siteFrom } from "../src/server/site.ts";
import { storyPage } from "../src/server/storyPage.ts";

const MIDNIGHT = endOf("2026-03-10");
const report = (outlet: string, hours: number, extra: Partial<Article> = {}): Article => ({
  url: `https://${outlet}.test/${hours}`, domain: `${outlet}.test`, title: `Dam bursts near northern town, says ${outlet}`, summary: "", seenAt: MIDNIGHT + hours * HOUR,
  image: null, language: "English", country: "Peru", relevance: 0, ...extra,
});
const save = (pages: Pages, stories: Article[][], hours: number): void =>
  void [...pages.save(stories.map((s) => s.toSorted((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0))), MIDNIGHT + (hours - 12) * HOUR, MIDNIGHT + hours * HOUR)];
const outlets = (pages: Pages, day: string): string[][] => pages.day(day, 10).map((p) => p.articles.map((a) => a.domain.replace(".test", "")).sort());

describe("days", () => {
  it("are those of the calendar, in the server's time zone", () => {
    assert.equal(dayOf(MIDNIGHT - 1), "2026-03-10");
    assert.equal(dayOf(MIDNIGHT), "2026-03-11");
    assert.ok(isDay("2026-03-10"));
    for (const no of ["2026-02-30", "2026-3-1", "2999-01-01", "x"]) assert.ok(!isDay(no), no);
  });

  it("each count the outlets that reported a story then", () => {
    const pages = new Pages(":memory:");
    const [a, b, c] = [report("a", -3), report("b", -2), report("c", 1)];
    save(pages, [[a, b, c]], 2);
    assert.deepEqual(outlets(pages, "2026-03-10"), [["a", "b"]]);
    assert.deepEqual(outlets(pages, "2026-03-11"), [["c"]]);
    // The first outlet reports it again the next day, when its earlier report is out of sight.
    save(pages, [[c, report("a", 11)]], 12);
    assert.deepEqual(outlets(pages, "2026-03-10"), [["a", "b"]]);
    assert.deepEqual(outlets(pages, "2026-03-11"), [["a", "c"]]);
    assert.equal(pages.find(pages.day("2026-03-11", 1)[0]?.id ?? "")?.articles.length, 3, "its own page has each outlet once");
    assert.deepEqual(pages.days(), ["2026-03-10", "2026-03-11"]);
  });

  it("are put right when a report turns out to be another story's", () => {
    const pages = new Pages(":memory:");
    const [a, b, x] = [report("a", 1), report("b", 2), report("x", 3)];
    save(pages, [[a, b, x]], 4);
    save(pages, [[a, b], [x]], 5);
    assert.deepEqual(outlets(pages, "2026-03-11"), [["a", "b"], ["x"]]);
  });

  it("go when their stories go, and join a file made before there were any", () => {
    const folder = mkdtempSync(join(tmpdir(), "days-"));
    try {
      const path = join(folder, "stories.db");
      const old = new DatabaseSync(path);
      old.exec("CREATE TABLE stories (id TEXT PRIMARY KEY, named TEXT NOT NULL, changed INTEGER NOT NULL, print TEXT NOT NULL, articles BLOB NOT NULL) STRICT; CREATE TABLE reports (name TEXT PRIMARY KEY, story TEXT NOT NULL) STRICT, WITHOUT ROWID");
      old.close();
      const pages = new Pages(path);
      save(pages, [[report("a", 1)]], 2);
      assert.equal(pages.days().length, 1);
      pages.dropBefore(MIDNIGHT + DAY);
      assert.deepEqual([pages.days(), pages.noted(5)], [[], []]);
      pages.close();
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe("the page of a day", () => {
  const html = '<title>x</title><meta name="description" content=""><!-- head --><!-- day -->';
  const pages = new Pages(":memory:");
  save(pages, [[report("a", -3, { title: "Fish <b> & chips prices rise again", summary: "Prices ".repeat(60) }), report("b", -2)], [report("c", 1)]], 2);
  const site = siteFrom({ PUBLIC_SITE: "1", SITE_NAME: "My & news" });

  it("lists its stories as text, with the days next to it", () => {
    const days = new Days(pages, site, new Removals("b.test"));
    const [story] = days.of("2026-03-10");
    assert.ok(story && story.summary.length <= 150);
    assert.equal(story.extent, "1 outlet");
    const made = dayPage(html, "2026-03-10", days.of("2026-03-10"), pages.days(), site, "https://x.test");
    assert.match(made, /Fish &#60;b&#62; &#38; chips/);
    assert.match(made, /<title>The news of Tuesday, March 10, 2026 \| My &#38; news</);
    assert.match(made, /rel="next" href="\/day\/2026-03-11"/);
    assert.ok(!/rel="prev"|noindex|<b>/.test(made));
  });

  it("leaves out what is removed later", () => {
    const removals = new Removals();
    const days = new Days(pages, site, removals);
    assert.equal(days.of("2026-03-10").length, 1);
    removals.read("a.test\nb.test");
    assert.equal(days.of("2026-03-10").length, 0);
    assert.match(dayPage(html, "2026-03-10", [], pages.days(), site, "https://x.test"), /noindex.*No stories are kept/s);
  });
});

describe("feeds", () => {
  const site = siteFrom({ SITE_NAME: "My news" });
  const big = Array.from({ length: 4 }, (_, i) => report(`o${i}`, i, { country: ["Peru", "Chile", "France"][i % 3] ?? "" }));

  it("name a story once, when enough outlets have it", () => {
    const pages = new Pages(":memory:", { outlets: 3, countries: 3 });
    save(pages, [big.slice(0, 2)], 2);
    assert.equal(pages.noted(5).length, 0);
    save(pages, [big.slice(0, 3)], 3);
    const [first] = pages.noted(5);
    assert.equal(first?.notedAt, MIDNIGHT + 2 * HOUR);
    save(pages, [big], 4);
    assert.deepEqual(pages.noted(5).map((s) => [s.id, s.notedAt]), [[first.id, first.notedAt]]);
  });

  it("are proper XML, whatever a headline holds", () => {
    const story = { path: "/story/abc/x", title: 'A & B <i> "c" \u0007', summary: "One & two", extent: "3 outlets" };
    const made = storyFeed([{ ...story, id: "abc", notedAt: MIDNIGHT }], site, "https://x.test") + dailyFeed([{ day: "2026-03-10", stories: [story] }], site, "https://x.test");
    assert.match(made, /<title>A &#38; B &#60;i&#62; &#34;c&#34; <\/title><link>https:\/\/x\.test\/story\/abc\/x<\/link><guid isPermaLink="false">abc</);
    // The description is HTML inside XML, so it is escaped twice.
    assert.match(made, /&#60;p&#62;One &#38;#38; two&#60;\/p&#62;/);
    assert.match(made, /<guid isPermaLink="false">day-2026-03-10</);
    assert.ok(!made.includes("\u0007"));
  });
});

describe("the site's name", () => {
  it("is on every page and picture, as text", () => {
    const site = siteFrom({ SITE_NAME: " My <news> " });
    assert.equal(fillPage("<title>{{name}}</title>{{name}}", site, true), "<title>My &#60;news&#62;</title>My &#60;news&#62;");
    const page = storyPage("<title>x</title><!-- head -->", { path: "/story/a", id: "a", articles: [report("a", 1)] }, site, "https://x.test");
    assert.match(page, /\| My &#60;news&#62;<\/title>/);
    assert.match(page, /og:site_name" content="My &#60;news&#62;"/);
    assert.match(previewOf([report("a", 1)], { countries: [], coasts: [], borders: [] }, site.name), />My &#60;news&#62;<\/text>/);
  });

  it("is short, and has a default", () => {
    assert.equal(siteFrom({}).name, "GDELT tracker");
    assert.throws(() => siteFrom({ SITE_NAME: "x".repeat(41) }));
    assert.throws(() => siteFrom({ SITE_NAME: "a\nb" }));
  });

  it("comes without feeds where there are no stories to keep", () => {
    assert.equal(fillPage("a<!-- feeds -->b<!-- /feeds -->c", siteFrom({}), false), "ac");
  });
});
