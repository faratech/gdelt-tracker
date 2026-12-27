import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Archive } from "../src/server/archive.ts";
import { assess, lineup, sameDevelopment, significance } from "../src/server/ranking.ts";
import { QUARTER, Store } from "../src/server/store.ts";
import { addSupportingReports } from "../src/server/supporting.ts";
import { allStories, inTurns, topStories, TopStories } from "../src/server/top.ts";
import { pace } from "../src/shared/coverage.ts";
import { idOf } from "../src/shared/links.ts";
import { classify, sectionBit, sectionsOf, SECTIONS, type Section } from "../src/shared/sections.ts";
import { toStory } from "../src/shared/stories.ts";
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

  it("connects complementary accounts of the same event while keeping reactions and unrelated incidents distinct", async () => {
    const group = (subject: string, offset: string) => reports(subject).map((a, i) => ({
      ...a, title: subject + (i % 2 ? " on Monday" : ""),
      domain: offset + a.domain, url: "https://" + offset + a.domain + "/story",
      summary: `A dockworkers strike disrupted grain shipments from the harbour in the northern city of Trujillo. Bulletin ${offset}${i}.`,
    }));
    const walkout = group("Dockworkers strike halts freight deliveries", "a");
    const shutdown = group("Dockworkers begin strike over union wages", "b");
    const response = group("Dockworkers protest minister’s proposal for talks", "c");
    assert.ok(sameDevelopment(assess(walkout, now), assess(shutdown, now)));
    assert.ok(!sameDevelopment(assess(walkout, now), assess(response, now)));
    const repeat = shutdown.map((a) => ({ ...a, summary: shutdown[0]!.summary }));
    assert.ok(!sameDevelopment(assess(walkout, now), assess(repeat, now)));
    const earlier = shutdown.map((a) => ({ ...a, seenAt: now - 6 * HOUR }));
    assert.ok(!sameDevelopment(assess(walkout, now), assess(earlier, now)));
    const fire = (country: string) => assess(group("Dockworkers strike after ship fire in " + country, "x"), now);
    assert.ok(!sameDevelopment(fire("Chile"), fire("Peru")));
    const result = await topStories([...walkout, ...shutdown, ...response], { outlets: 3, countries: 2 }, now);
    assert.deepEqual(result.top.map((g) => g.length).sort((a, b) => b - a), [12, 6]);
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
    assert.ok(active.some((a) => a.domain === highlights[0]?.domain && a.title === highlights[0].title));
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

  it("requires a second publisher even if one article has both GKG and Web NGrams evidence", () => {
    const group = reports("extra hours for residents", 4).map((a) => ({ ...a, summary: "A longer vaccination program starts next week." }));
    const health = sectionBit("health");
    const graph = new Map([[idOf(group[0]!.url), health]]);
    const signals = new Map([[idOf(group[0]!.url), { sections: health, phrases: [] }]]);
    assert.deepEqual(classify(group, graph, signals), []);
    signals.set(idOf(group[1]!.url), { sections: health, phrases: [] });
    assert.deepEqual(classify(group, graph, signals).map((a) => a.section), ["health"]);
    assert.deepEqual(classify(group.map((a) => ({ ...a, summary: "" })), graph, signals), []);
  });

  it("reduces the weight of widely copied wording even with different headlines", () => {
    const group = reports("bridge expansion");
    const repeated = Array.from({ length: 16 }, (_, i) => i);
    const signals = new Map(group.map((a) => [idOf(a.url), { sections: 0, phrases: repeated }]));
    const baseline = assess(group, now);
    const copies = assess(group, now, undefined, signals);
    assert.ok(copies.breadth < baseline.breadth && copies.momentum < baseline.momentum);
    assert.equal(assess(group, now, undefined, new Map([...signals].slice(0, 2))).breadth, baseline.breadth);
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

describe("additional sources after ranking", () => {
  const match = (groups: Article[][], outsiders: Article[], eligible: (a: Article) => boolean = () => true) =>
    inTurns(addSupportingReports(groups, outsiders.map((a) => toStory([a])), eligible));
  const original = (title: string, size = 5) => reports(title, size).map((a) => ({ ...a, title }));
  const local = (title: string, summary = "", domain = "local.test"): Article =>
    ({ ...reports("city desk", 1)[0]!, domain, title, summary, url: `https://${domain}/story` });

  it("adds local reporting on a city named in two introductions without changing eligibility or order", async () => {
    const story = original("People killed in crush at Cameroon stadium before Tiakola concert")
      .map((a) => ({ ...a, summary: "A crowd surge before a stadium concert in Yaoundé, officials say." }));
    const report = local("Tiakola Yaoundé Concert Toll Rises to 20 — Reports", "People were injured at Tiakola's concert in Yaoundé.");
    const other = reports("downtown hospital expansion");
    const before = await topStories([...story, ...other], undefined, now);
    const after = await topStories([report, ...story, ...other], undefined, now);
    assert.equal(after.supportingReports, 1);
    assert.equal(after.candidates, before.candidates);
    assert.deepEqual(after.top.map((g) => g.filter((a) => a !== report)), before.top);
    assert.equal(allStories(after).filter((g) => g.includes(report)).length, 1);
    assert.equal((await topStories([...story.slice(0, 4), report], undefined, now)).top.length, 0);
    assert.equal(await match([story], [{ ...report, summary: "" }]), 0);
    story.slice(1).forEach((a) => { a.summary = ""; });
    assert.equal(await match([story], [report]), 0);
  });

  it("requires details of the event beyond shared names or a show title", async () => {
    const sports = original("Falcons player Jamie Redford drives push toward playoffs");
    const culture = original("Sisters in Arms fans slam drama prequel");
    assert.equal(await match([sports], [local("Jamie Redford stars in Falcons victory")]), 0);
    assert.equal(await match([culture], [local("Sisters in Arms confirms Helen's fate")]), 0);
    assert.equal(await match([sports], [local("Jamie Redford drives Falcons rebound")]), 1);
  });

  it("avoids conflicting locations, ambiguous stories, excluded articles, duplicate URLs and publisher sites", async () => {
    const title = "Crowd crush before Belmont concert in France";
    const story = original(title);
    const report = local("Belmont concert disrupted by crowd crush in France");
    assert.equal(await match([story], [local(report.title.replace("France", "Peru"))]), 0);
    assert.equal(await match([story, original(title)], [report]), 0);
    assert.equal(await match([story], [report], () => false), 0);
    assert.equal(await match([story], [{ ...report, url: story[0]!.url }]), 0);
    assert.equal(await match([story], [local(report.title, "", "city.paper0.test")]), 0);
    assert.equal(await match([story], [report, local(report.title, "", "city.local.test")]), 1);
  });

  it("matches alternative headlines when three repeated phrases link the new source to two accounts", async () => {
    const group = original("Belmont bridge closure diverts traffic");
    const item = local("Belmont bridge faces lengthy repairs");
    const found = new Set<string>();
    const signals = new Map([group[0]!, item].map((a) => [idOf(a.url), { sections: 0, phrases: [9, 11, 12, 50] }]));
    const add = () => inTurns(addSupportingReports([group], [toStory([item])], () => true, { signals, found }));
    assert.equal(await add(), 0);
    signals.set(idOf(group[1]!.url), { sections: 0, phrases: [11, 12, 34] });
    assert.equal(await add(), 0);
    signals.set(idOf(group[1]!.url), { sections: 0, phrases: [9, 11, 12] });
    assert.equal(await add(), 1);
    assert.deepEqual([...found], [item.url]);
  });

  it("uses only original accounts to corroborate matches and bounds additional reading", async () => {
    const story = original("Belmont ferry crash closes marina pier");
    story[0]!.title += " near Kingswood shipyard";
    const first = local("Belmont ferry crash near Kingswood shipyard");
    const second = local("Kingswood shipyard ferry crash", "", "second.test");
    assert.equal(await match([story], [first, second]), 1);
    assert.ok(story.includes(first));
    assert.ok(!story.includes(second));
    const others = Array.from({ length: 5 }, (_, i) => local(first.title, "", `extra${i}.test`));
    assert.equal(await match([original(story[1]!.title)], others), 3);
    assert.equal(await match([original(story[1]!.title, 23)], others), 1);
  });
});
