import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Archive } from "../src/server/archive.ts";
import { assess, lineup, significance } from "../src/server/ranking.ts";
import { QUARTER, Store } from "../src/server/store.ts";
import { allStories, topStories, TopStories } from "../src/server/top.ts";
import { pace } from "../src/shared/coverage.ts";
import { idOf } from "../src/shared/links.ts";
import { classify, sectionBit, sectionsOf, SECTIONS, type Section } from "../src/shared/sections.ts";
import { HOUR, MINUTE } from "../src/shared/time.ts";
import type { Article } from "../src/shared/types.ts";

const now = Date.parse("2026-11-02T12:00:00Z");
const nations = ["Peru", "France", "Greece", "Canada", "India"];
const variations = ["opens", "unveils", "extends", "restores", "expands", "announces"];
const reports = (topic: string, size = 6, hours = 0.2): Article[] => Array.from({ length: size }, (_, i) => ({
  title: "Council " + variations[i % variations.length] + " " + topic,
  domain: `paper${i}.test`, url: `https://paper${i}.test/desk/${encodeURIComponent(topic)}/${i}`,
  seenAt: now - hours * HOUR, country: nations[i % nations.length]!, summary: "",
  image: null, language: "English", relevance: 0,
}));

describe("choosing the current edition", () => {
  it("promotes a developing story above a broad stale one with a lone late pickup", () => {
    const old = reports("stadium contract", 60, 10);
    old[0]!.seenAt = now;
    const ongoing = reports("library program");
    const a = assess(old, now), b = assess(ongoing, now);
    assert.ok(a.age >= 7);
    assert.ok(significance(b, null) > significance(a, null));
    assert.deepEqual(lineup([a, b], null, 1), [ongoing]);
    assert.ok(significance(a, "science") > significance(a, "sport"));
    const rediscovered = assess(ongoing.map((x) => ({ ...x, publishedAt: now - 8 * HOUR })), now);
    assert.equal(rediscovered.age, 8);
    assert.equal(rediscovered.momentum, 0);
    assert.equal(pace(rediscovered.articles, now).breaking, false);
  });

  it("rewards accelerating coverage, varied accounts and corroborated consequences", () => {
    const recent = reports("harbour road", 6);
    const stalled = recent.map((a, i) => i < 2 ? a : { ...a, seenAt: now - 1.5 * HOUR });
    const earlier = stalled.map((a, i) => i < 2 ? a : { ...a, seenAt: now - 3 * HOUR });
    const copied = recent.map((a) => ({ ...a, title: recent[0]!.title }));
    assert.ok(assess(recent, now).momentum > assess(stalled, now).momentum);
    assert.ok(assess(earlier, now).momentum > assess(stalled, now).momentum);
    assert.ok(significance(assess(recent, now), null) > significance(assess(copied, now), null));
    assert.ok(assess(reports("harbour evacuation"), now).impact > 1);
    assert.equal(assess(copied.map((a) => ({ ...a, title: "Residents receive an evacuation warning" })), now).impact, 1);
  });

  it("reduces network syndication, collapses subdomains and keeps syndicated promotions out of leads", () => {
    const group = reports("new software platform");
    const regional = group.map((a, i) => ({ ...a, domain: `desk${i}.national.test` }));
    assert.equal(assess(regional, now).sites, 1);
    const shared = group.map((a) => ({ ...a, title: "Company unveils new software platform" }));
    const mirrors = shared.map((a) => ({ ...a, url: `https://${a.domain}/news/company-unveils-its-new-software-platform` }));
    assert.ok(assess(mirrors, now).breadth < assess(shared, now).breadth);
    const wire = mirrors.map((a) => ({ ...a, url: a.url.replace("/news/", "/press-releases/") }));
    const press = assess(wire, now);
    assert.equal(press.release, true);
    assert.deepEqual(lineup([press], null, 1), []);
    assert.deepEqual(lineup([press], "technology", 1), []);
    assert.equal(assess([wire[0]!, ...group.slice(1)], now).release, false);
  });

  it("spaces closely related coverage without pooling different reports", () => {
    const lead = assess(reports("coastal bridge repairs"), now);
    const followup = assess(reports("coastal bridge repairs tomorrow"), now);
    const other = assess(reports("mountain school project", 4), now);
    const result = lineup([lead, followup, other], null, 3);
    assert.deepEqual(result[1], other.articles);
    assert.deepEqual(result.map((s) => s.length), [6, 4, 6]);
  });

  it("uses common context in different excerpts to avoid filling the page with a single event", () => {
    const one = assess(reports("harbour bridge contract closure engineers repairs cranes safety").map((a, i) => ({
      ...a, summary: `The project includes divers and cables in district ${i}.`,
    })), now);
    const two = assess(reports("harbour bridge contract divers cables traffic buses trains"), now);
    const other = assess(reports("mountain school opening", 4), now);
    const unrelated = assess(reports("railway extension budget", 4), now);
    assert.ok(one.context.has("diver") && one.context.has("cable"));
    const picks = lineup([one, two, other, unrelated], null, 3);
    assert.ok(picks.includes(other.articles) && picks.includes(unrelated.articles));
    assert.ok(!(picks.includes(one.articles) && picks.includes(two.articles)));
  });

  it("gives each desk its own candidates even when a story is local", async () => {
    const local = reports("vaccine clinics for children", 3).map((a) => ({ ...a, country: "Peru" }));
    const wide = reports("merchant banking headquarters", 8);
    const { top, sections } = await topStories([...local, ...wide], undefined, now);
    assert.equal(top.length, 1);
    assert.match(top[0]![0]!.title, /banking/);
    assert.equal(sections.health.length, 1);
    assert.equal(sections.health[0]?.length, 3);
    assert.equal(sections.business.length, 1);
  });

  it("keeps lead priority across sections and schedules crossover articles only once", () => {
    const [a, b, c, d, e] = ["port", "health", "tech", "finance", "strikes"].map((s) => reports(s)) as [Article[], Article[], Article[], Article[], Article[]];
    const sections = Object.fromEntries(Object.keys(SECTIONS).map((s) => [s, [] as Article[][]])) as Record<Section, Article[][]>;
    sections.world = [a, e];
    sections.business = [b, d];
    sections.technology = [c, d];
    sections.health = [b];
    assert.deepEqual(allStories({ top: [a], sections }), [a, b, c, e, d]);
  });

  it("keeps the public status aggregate and excludes earlier publications without dropping them from search", async (t) => {
    const time = Math.floor(Date.now() / QUARTER) * QUARTER;
    const store = new Store(":memory:");
    t.after(() => store.close());
    const active = reports("new vaccine clinics for children", 3);
    const expired = reports("large banking agreement").map((a) => ({ ...a, publishedAt: time - 24 * HOUR }));
    store.add(time + MINUTE, [...active, ...expired]);
    const archive = new Archive(store);
    const top = new TopStories(archive);
    archive.knowledge = { latest: time, batches: 1, topics: new Map(active.map((a) => [idOf(a.url), sectionBit("health")])) };
    const editions: number[][] = [];
    top.onEdition = (groups, count, leads) => { editions.push([groups.length, count, leads]); };
    await top.refresh();
    assert.equal(top.status?.olderArticles, expired.length);
    assert.equal(top.status?.articles, 3);
    assert.equal(top.status?.topicMatches, 3);
    assert.equal(top.status?.sections.health, 1);
    const highlights = top.highlights(top.status!.asOf, (a) => a);
    assert.equal(highlights.length, 1);
    assert.equal(highlights[0]?.section, "health");
    assert.equal(highlights[0]?.story, idOf(active.at(-1)!.url));
    assert.deepEqual(top.highlights(top.status!.asOf - 1, (a) => a), []);
    assert.deepEqual(top.highlights(top.status!.asOf, (a) => a.slice(0, 2)), []);
    assert.equal((await top.get(null))?.stories.length, 0);
    assert.deepEqual(editions, [[1, 0, 1]]);
    assert.doesNotMatch(JSON.stringify(top.status), /paper|https:|banking|vaccine/);
    assert.equal([...store.search('"banking"', 0, null)].length, expired.length);
  });
});

describe("filing stories into sections", () => {
  it("combines repeated topic matches with corroboration from article summaries", () => {
    const group = reports("extra hours for residents", 4);
    const tags = new Map(group.map((a) => [idOf(a.url), sectionBit("health")]));
    assert.deepEqual(classify(group, tags), []);
    const confirmed = group.map((a) => ({ ...a, summary: "The city is extending its vaccination program." }));
    assert.deepEqual(classify(confirmed, tags).map((a) => a.section), ["health"]);
    assert.deepEqual(classify(confirmed, new Map([tags.entries().next().value!])), []);
  });

  it("avoids health and finance placements from incidental mentions", () => {
    const event = reports("crowd crush", 6).map((a) => ({ ...a,
      title: "Crowd crush leaves dozens injured during festival in the West Bank",
      summary: "Doctors and health workers responded at a nearby medical facility." }));
    const tags = new Map(event.map((a) => [idOf(a.url), sectionBit("health") | sectionBit("business")]));
    assert.deepEqual(classify(event, tags).map((a) => a.section), ["world"]);
    assert.deepEqual(sectionsOf(reports("football coach after knee surgery")), ["sport"]);
    assert.deepEqual(sectionsOf(reports("actor after cancer diagnosis")), ["culture"]);
    assert.deepEqual(sectionsOf(reports("plan for central bank to combat inflation")), ["business"]);
    assert.deepEqual(sectionsOf(reports("SpaceX launch program")), ["science"]);
  });
});
