import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { illustrationFor, subjectOf, type Illustration } from "../src/client/editorial.ts";
import { toStory } from "../src/shared/stories.ts";
import { drawingFor } from "../src/client/topics.ts";
import { fillPage, Removals, shown, siteFrom } from "../src/server/site.ts";
import type { Article } from "../src/shared/types.ts";

const article = (extra: Partial<Article> = {}): Article => ({
  url: "https://www.example.com/a", title: "Dam bursts", summary: "", seenAt: 1, image: "https://x.test/p.jpg", domain: "example.com",
  language: "English", country: "Peru", relevance: 0, ...extra,
});

describe("a public site", () => {
  it("leaves out photos and shortens summaries, unless told otherwise", () => {
    const long = article({ summary: "word ".repeat(60).trim() });
    const [own] = shown([long], siteFrom({}), new Removals());
    assert.deepEqual(own, long);
    const [open] = shown([long], siteFrom({ PUBLIC_SITE: "1" }), new Removals());
    assert.equal(open?.image, null);
    assert.ok(open && open.summary.length <= 150 && open.summary.endsWith("word…"));
    assert.equal(siteFrom({ PUBLIC_SITE: "1", PHOTOS: "1" }).photos, true);
    assert.equal(siteFrom({ PHOTOS: "0" }).photos, false);
  });

  it("puts the contact on the page as text", () => {
    const html = '<html lang="en"><!-- removal -->';
    assert.equal(fillPage(html, siteFrom({}), true), '<html lang="en">');
    assert.match(fillPage(html, siteFrom({ PUBLIC_SITE: "1", CONTACT: "me@example.com" }), true), /data-photos="off">.*href="mailto:me@example.com"/);
    assert.match(fillPage(html, siteFrom({ CONTACT: 'https://example.com/?a="><script>' }), true), /&#34;&#62;&#60;script&#62;/);
    assert.throws(() => siteFrom({ CONTACT: "javascript:alert(1)" }));
  });
});

describe("removals", () => {
  const removals = new Removals("# list\n\nExample.com\nhttps://www.other.test/news/1/ # by mail\nthird.test/x?id=2\n");
  const has = (url: string, domain = new URL(url).hostname): boolean => removals.has({ url, domain });

  it("cover an outlet and its subdomains, but no other name that ends alike", () => {
    assert.ok(has("https://example.com/b"));
    assert.ok(has("https://sport.example.com/b"));
    assert.ok(!has("https://myexample.com/b"));
    assert.ok(!has("https://example.com.test/b"));
  });

  it("cover one article, however its address is written", () => {
    assert.ok(has("http://other.test/news/1"));
    assert.ok(!has("https://other.test/news/2"));
    assert.ok(has("https://third.test/x?id=2"));
    assert.ok(!has("https://third.test/x?id=3"));
  });
});

describe("drawings", () => {
  const drawn = (...titles: string[]) => {
    const articles = titles.map((title) => article({ title }));
    return drawingFor(articles, articles[0] ?? article());
  };

  it("fit the subject", () => {
    assert.equal(drawn("Stocks climb on Wall Street"), "chart");
    assert.equal(drawn("Lakers beat Celtics in overtime"), "hoop");
    assert.equal(drawn("Pope appeals for unity"), null);
    assert.equal(drawn("Thunder host Timberwolves"), null);
  });

  it("are left out where people were hurt, or where few headlines agree", () => {
    assert.equal(drawn("Flooding hits capital", "Floods kill 115 in capital"), null);
    assert.equal(drawn("Singer dies aged 80, album due"), null);
    assert.equal(drawn("Football club sold", "Investor buys team", "Takeover agreed"), null);
  });
});

describe("editorial illustrations", () => {
  it("identifies a headline topic independently of the outlet's country", () => {
    const lead = article({ title: "Bank cuts interest rates for the second time", country: "Peru" });
    const subject = subjectOf(toStory([lead]));
    assert.equal(subject.label, "Economy");
    assert.deepEqual(subjectOf(toStory([{ ...lead, country: "France" }])), subject);
  });

  it("varies nearby pictures and leaves a story text-only when every option was just used", () => {
    const recent = new Map<Illustration, number>();
    const subject = subjectOf(toStory([article({ title: "Airlines plan more flights" })]));
    assert.equal(illustrationFor(subject, recent, 0), "travel");
    assert.equal(illustrationFor(subject, recent, 1), "world");
    assert.equal(illustrationFor(subject, recent, 2), null);
    assert.equal(illustrationFor(subject, recent, 7), "travel");
  });
});
