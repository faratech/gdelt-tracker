import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { idOf, slugOf, storyIn, storyPath } from "../src/shared/links.ts";
import { layoutOf, spotsOf, spread } from "../src/shared/map.ts";
import { toStory } from "../src/shared/stories.ts";
import { DAY, HOUR } from "../src/shared/time.ts";
import type { Article } from "../src/shared/types.ts";
import { PageKeeper, Pages } from "../src/server/pages.ts";
import { linesOf, previewOf } from "../src/server/preview.ts";
import { Removals, siteFrom } from "../src/server/site.ts";
import { pathOf, robots, sitemap, storyPage } from "../src/server/storyPage.ts";

const NOW = 100 * DAY;
const report = (name: string, hoursAgo: number, extra: Partial<Article> = {}): Article => ({
  url: `https://${name}.test/a`, domain: `${name}.test`, title: "Dam bursts near northern town", summary: "", seenAt: NOW - hoursAgo * HOUR,
  image: null, language: "English", country: "Peru", relevance: 0, ...extra,
});
const name = (a: Article): string => idOf(a.url);
const save = (pages: Pages, stories: Article[][], hours = 12, now = NOW): void => void [...pages.save(stories, now - hours * HOUR, now)];

describe("the address of a story", () => {
  it("reads like its headline", () => {
    assert.equal(slugOf("Beyoncé's $10m “Dam” – bursts!"), "beyonces-10m-dam-bursts");
    assert.ok(slugOf("word ".repeat(40)).length <= 70);
    assert.equal(storyPath("abc", "地震"), "/story/abc");
  });

  it("is known again, whatever headline it has", () => {
    assert.equal(storyIn(storyPath("abc1", "Dam bursts")), "abc1");
    assert.equal(storyIn("/story/abc1"), "abc1");
    assert.equal(storyIn("/story/abc1/x/y"), null);
    assert.equal(storyIn("/story/../x"), null);
  });
});

describe("the pages of stories", () => {
  it("are found by any report, and keep their name as reports come and go", () => {
    const pages = new Pages(":memory:");
    const [a, b, c, d] = [report("a", 11), report("b", 10), report("c", 5), report("d", 0)];
    save(pages, [[c, b, a]]);
    const { id, named } = pages.find(name(b)) ?? assert.fail();
    // Seven hours later the first two are out of sight.
    save(pages, [[d, c]], 5);
    const later = pages.find(name(d)) ?? assert.fail();
    assert.deepEqual([later.id, later.named], [id, named]);
    assert.deepEqual(later.articles.map((x) => x.domain), ["d.test", "c.test", "b.test", "a.test"]);
    assert.equal(pages.find("none"), null);
  });

  it("let go of recent reports that turn out to be another story's", () => {
    const pages = new Pages(":memory:");
    const [a, b, c, x, y] = [report("a", 6), report("b", 5), report("c", 5), report("x", 4), report("y", 3)];
    save(pages, [[y, x, c, b, a]]);
    save(pages, [[c, b, a], [y, x]]);
    const [first, second] = [pages.find(name(a)), pages.find(name(y))];
    assert.deepEqual(first?.articles.map((r) => r.domain).sort(), ["a.test", "b.test", "c.test"]);
    assert.deepEqual(second?.articles.map((r) => r.domain), ["y.test", "x.test"]);
    assert.notEqual(first?.id, second?.id);
  });

  it("keeps the main address with the largest continuing group in either lineup order", () => {
    for (const reverse of [false, true]) {
      const pages = new Pages(":memory:");
      const [a, b, c, x, y] = [report("a", 5), report("b", 4), report("c", 3), report("x", 2), report("y", 1)];
      save(pages, [[y, x, c, b, a]]);
      const groups = [[y, a], [x, c, b]];
      save(pages, reverse ? groups.reverse() : groups);
      assert.equal(pages.currentId(name(b)), name(a));
      assert.equal(pages.find(name(a))?.id, name(a));
      assert.equal(pages.currentId(name(a)), name(y));
      assert.equal(pages.find(name(y))?.articles.length, 2);
      save(pages, [[x, c, b], [y, a]]);
      assert.equal(pages.currentId(name(a)), name(y));
      assert.equal(pages.find(name(x))?.id, name(a));
      pages.close();
    }
  });

  it("prefers a published continuation only when reports substantially overlap", () => {
    for (const size of [1, 3]) {
      const pages = new Pages(":memory:");
      const first = Array.from({ length: size }, (_, n) => report("first" + n, 7 - n));
      const other = Array.from({ length: 5 }, (_, n) => report("second" + n, 5 - n));
      save(pages, [first, other]);
      const published = name(first.at(-1)!);
      pages.published = (id) => published === id;
      save(pages, [[...other, ...first]]);
      const preferred = size === 3 ? published : name(other.at(-1)!);
      assert.equal(pages.currentId(name(other[0]!)), preferred);
      assert.equal(pages.find(published)?.id, published);
      pages.close();
    }
  });

  it("note when they last gained a report, and are dropped long after", () => {
    const pages = new Pages(":memory:");
    const [a, b, c] = [report("a", 6), report("b", 5), report("c", 1)];
    save(pages, [[b, a]]);
    save(pages, [[b, a]], 12, NOW + HOUR);
    assert.equal(pages.find(name(a))?.changedAt, NOW);
    save(pages, [[c, b, a]], 12, NOW + 2 * HOUR);
    assert.equal(pages.latest(5)[0]?.changedAt, NOW + 2 * HOUR);
    void [...new PageKeeper(pages, 0).keep([], 0)];
    assert.equal(pages.latest(5).length, 1, "zero days keeps all");
    void [...new PageKeeper(pages, 30).keep([], 0)];
    assert.equal(pages.find(name(a)), null);
  });
});

describe("a story's page", () => {
  const html = '<title>GDELT tracker</title><meta name="description" content="x"><!-- head --><div id="list-page"><!-- story --><article hidden></article><!-- /story -->';
  const nasty = report("a", 1, { title: 'Dam "bursts" </script><script>alert(1)</script> $& near town', summary: "The dam <b>burst</b> on Monday near the town." });
  const page = { path: "/story/abc/dam", id: "abc", articles: [nasty, report("b", 2)] };

  it("has the story, its picture and its address, all as text", () => {
    const made = storyPage(html, page, siteFrom({ PUBLIC_SITE: "1" }), "https://news.test");
    assert.match(made, /<link rel="canonical" href="https:\/\/news\.test\/story\/abc\/dam">/);
    assert.match(made, /property="og:image" content="https:\/\/news\.test\/preview\/abc\.png"/);
    assert.ok(!/<script>|<b>burst|noindex|<!--/.test(made));
    const data = /id="story-data">(.*?)<\/script>/s.exec(made)?.[1] ?? "";
    assert.equal((JSON.parse(data) as typeof page).articles[0]?.title, nasty.title);
  });

  it("is only for search engines on a public site", () => {
    assert.match(storyPage(html, page, siteFrom({}), "http://localhost"), /name="robots" content="noindex"/);
    assert.ok(!robots(siteFrom({}), "https://x.test").includes("Sitemap"));
    assert.ok(robots(siteFrom({ PUBLIC_SITE: "1" }), "https://x.test").includes("Sitemap: https://x.test/sitemap.xml"));
    assert.throws(() => siteFrom({ SITE_URL: "news.test" }));
  });

  it("drops a removed report's headline from its address", () => {
    const listed = { id: "abc", named: nasty, changedAt: NOW };
    assert.equal(pathOf(listed, new Removals("a.test")), "/story/abc");
    assert.match(sitemap([listed], ["2026-12-25"], new Removals(), "https://x.test"), /<loc>https:\/\/x\.test\/story\/abc\/dam-bursts/);
    assert.match(sitemap([], ["2026-12-25"], new Removals(), "https://x.test"), /<loc>https:\/\/x\.test\/day\/2026-12-25</);
  });
});

describe("maps", () => {
  const over = (countries: string[], hours: number) => spotsOf(toStory(countries.map((country, i) => report(`o${i}`, hours * (1 - i / countries.length), { country }))));

  it("are only for stories taken up around the world", () => {
    const many = ["Peru", "Chile", "France", "Japan", "India", "Kenya", "Canada", "Ghana"];
    assert.ok(spread(over(many, 8)));
    assert.ok(!spread(over(many.slice(0, 5), 8)));
    assert.ok(!spread(over(many, 0.5)));
    assert.ok(!spread(over([...many, ...Array<string>(10).fill("United States")], 8)), "mostly one country");
  });

  it("begin where the story was first seen", () => {
    const [head, ...rest] = over(["Peru", "Chile", "France"], 8);
    assert.ok(head);
    const { first, ends } = layoutOf([head, ...rest], 600, 300);
    assert.equal(first.name, "Peru");
    assert.equal(ends.length, 2);
  });

  it("go into the picture of a link only for such stories, with the headline as text", () => {
    const svg = previewOf([report("a", 1, { title: "Fish & chips <now>" })], { countries: [["Peru", [-750, -100], [-750, -100]]], coasts: [], borders: [] }, "My news");
    assert.match(svg, /Fish &#38; chips &#60;now&#62;/);
    assert.match(svg, /Reported by 1 outlet</);
    assert.ok(!svg.includes("<circle"));
    assert.equal(linesOf("word ".repeat(60).trim()).length, 4);
    assert.ok(linesOf("word ".repeat(60).trim()).at(-1)?.endsWith("…"));
  });
});
