import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { accounts, bestAccount } from "../src/shared/accounts.ts";
import { addressOf, readAddress } from "../src/client/address.ts";
import { Outlets, ReadStories, storyWith } from "../src/client/prefs.ts";
import { tidySummary, withoutRepeats } from "../src/server/summary.ts";
import { newestStories, topStories } from "../src/server/top.ts";
import { idOf } from "../src/shared/links.ts";
import { sought } from "../src/shared/query.ts";
import { sectionsOf } from "../src/shared/sections.ts";
import { toStory } from "../src/shared/stories.ts";
import type { Article } from "../src/shared/types.ts";

const kept = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } });
beforeEach(() => kept.clear());

let made = 0;
const report = (extra: Partial<Article> = {}): Article => {
  const n = ++made;
  return { url: `https://o${n}.test/${n}`, domain: `o${n}.test`, title: "Dam bursts near northern town", summary: "", seenAt: 1000 + n, image: null, language: "English", country: "Peru", relevance: 1, ...extra };
};

describe("summaries", () => {
  it("are left out when they say nothing new", () => {
    const title = "Dam bursts near northern town after days of rain";
    assert.equal(tidySummary("Dam bursts near northern town", title), "");
    assert.equal(tidySummary("Copyright 2026 Example Media. All rights reserved.", title), "");
    assert.equal(tidySummary("Get the latest news and updates from Example Media.", title), "");
    assert.equal(tidySummary(`${title} - Hundreds of people left their homes overnight.`, title), "Hundreds of people left their homes overnight.");
    const long = tidySummary("Hundreds of people left their homes. ".repeat(20), title);
    assert.ok(long.length <= 300 && long.endsWith("…"));
  });

  it("are left out when a site has one text for everything", () => {
    const entry = (title: string, summary: string) => ({ url: `https://a.test/${title}`, title, summary, image: null, domain: "a.test", language: "English", country: "" });
    assert.deepEqual(withoutRepeats([entry("One", "News for the valley"), entry("Two", "News for the valley"), entry("Three", "A dam burst")]).map((e) => e.summary), ["", "", "A dam burst"]);
  });

  it("are folded together when outlets use the same text", () => {
    const text = "Hundreds of people left their homes overnight as water poured through the valley.";
    const reports = [report({ summary: text }), report({ summary: `${text.slice(0, 66)}…` }), report({ summary: "Engineers had warned about cracks in the wall for several months." }), report()];
    const [first, second, ...rest] = accounts(reports);
    assert.deepEqual([first?.article, first?.same, second?.article, rest.length], [reports[0], [reports[1]], reports[2], 0]);
    assert.equal(accounts(reports, (a) => a === reports[2])[0]?.article, reports[2], "a preferred outlet comes first");
  });

  it("prefers a complete excerpt to a truncated lead while respecting preferred outlets", () => {
    const cut = report({ summary: "A dam bursts near the northern town. City workers have been…" });
    const full = report({ summary: "The dam near the northern town gave way after rain." });
    const story = { ...toStory([cut, full]), lead: cut };
    assert.equal(bestAccount(story), full);
    assert.equal(bestAccount(story, (a) => a === cut), cut);
  });

  it("lead with one about the story, not the outlet", () => {
    const about = report({ summary: "A dam near the town burst on Monday, and hundreds left." });
    assert.equal(bestAccount(toStory([report({ summary: "Example Media is the voice of the valley since 1950, on air and online every single day." }), about])), about);
    assert.equal(bestAccount(toStory([report()])), null);
  });
});

describe("read stories", () => {
  it("are known again, also when grouped differently, and tell what is new", () => {
    const reports = Array.from({ length: 9 }, () => report());
    const read = new ReadStories();
    assert.equal(read.gained(reports), null);
    read.mark(toStory(reports));
    assert.equal(read.gained(reports), 0);
    assert.equal(new ReadStories().gained([...reports, report({ seenAt: 9000 }), report({ seenAt: 9001 })]), 2);
    assert.equal(read.gained([report()]), null);
    read.mark(toStory([...reports, report({ seenAt: 9000 })]));
    assert.equal((JSON.parse(kept.get("read") ?? "[]") as unknown[]).length, 1);
  });

  it("start afresh when the browser's copy is damaged", () => {
    kept.set("read", '[["x"],5,[[1],2],{"a":1}]');
    kept.set("outlets", "{oops");
    assert.equal(new ReadStories().gained([report()]), null);
    assert.deepEqual(new Outlets().all("hide"), []);
  });
});

it("remembers outlets, including the sites below them", () => {
  const outlets = new Outlets();
  outlets.set("example.com", "hide");
  outlets.set("good.org", "prefer");
  assert.equal(new Outlets().of("news.example.com"), "hide");
  assert.equal(outlets.of("notexample.com"), null);
  outlets.set("example.com", null);
  assert.deepEqual([new Outlets().all("hide"), new Outlets().all("prefer")], [[], ["good.org"]]);
});

describe("addresses", () => {
  const read = (address: string) => readAddress(new URL(address, "https://x.test"));

  it("lead back to what was shown", () => {
    for (const address of ["/", "/?section=business", "/?section=saved&story=abc", "/story/abc", "/story/abc?country=Peru", "/?country=Peru", "/?q=dam+burst&timespan=3d&country=Peru&story=abc"]) {
      const { story, ...place } = read(address);
      assert.equal(addressOf(place, { story }), address);
    }
  });

  it("fall back to the top stories", () => {
    const { view, tab, country } = read("/?section=gossip&country=Atlantis");
    assert.deepEqual([view, tab, country], ["home", "top", null]);
  });

  it("find a story by any of its reports", () => {
    const [a, b] = [toStory([report(), report()]), toStory([report()])];
    assert.equal(storyWith([b, a], idOf(a.articles[1]?.url ?? "")), a);
    assert.equal(storyWith([a, b], "none"), undefined);
  });
});

it("marks the words that were searched for", () => {
  assert.deepEqual(sought("the dam OR flood -trump theme:WAR"), ["dam", "flood"]);
  assert.deepEqual(sought('("wild fire" OR bushfire) -"fire sale" -smoke'), ["wild fire", "bushfire"]);
});

describe("sections", () => {
  it("come from the outlets' own sections, and else from headlines", () => {
    const filed = (folder: string, title = "Something happened today") => report({ title, url: `https://a${++made}.test/${folder}/story-${made}` });
    assert.deepEqual(sectionsOf([filed("sport"), filed("sport"), filed("news")]), ["sport"]);
    assert.ok(sectionsOf([report({ title: "Stock market falls as inflation rises" }), report({ title: "Inflation rises and stock market falls" })]).includes("business"));
    assert.deepEqual(sectionsOf([report(), report(), report()]), []);
  });

  it("distinguishes the television programme from Chelsea football coverage", () => {
    assert.deepEqual(sectionsOf([report({ title: "Made in Chelsea star talks about next series" })]), ["culture"]);
    assert.deepEqual(sectionsOf([report({ title: "Chelsea sign new midfielder" })]), ["sport"]);
  });

  it("take stories with fewer outlets than the top stories", async () => {
    const story = Array.from({ length: 4 }, () => report({ title: "Champion wins the final match in extra time", url: `https://s${++made}.test/sport/${made}` }));
    const { top, sections } = await topStories(story);
    assert.equal(top.length, 0);
    assert.equal(sections.sport.length, 1);
  });
});

it("gives a topic's newest stories, each once", async () => {
  const quake = "Earthquake shakes island capital and cuts power";
  const stories = await newestStories([
    report({ title: "Library opens after long repairs", seenAt: 1 }),
    ...["Peru", "Chile"].map((country, i) => report({ title: quake, country, seenAt: 10 + i })),
    report({ title: "Ferry company changes its timetable", seenAt: 5 }),
    report({ title: "Painter donates works to museum", seenAt: 4 }),
  ]);
  assert.equal(stories.length, 3);
  assert.deepEqual([stories[0]?.outlets, stories[0]?.countries, stories[0]?.newest], [2, 2, 11]);
});
