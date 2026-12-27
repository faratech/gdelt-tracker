import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { topStories } from "../src/server/top.ts";
import { groupStories, headlineWords, reach } from "../src/shared/stories.ts";
import type { Article } from "../src/shared/types.ts";

let next = 0;
const report = (title: string, extra: Partial<Article> = {}): Article => {
  const id = next++;
  return {
    url: `https://${id}.example/`, title, summary: "", seenAt: 1000 - id, image: null, domain: `${id}.example`,
    language: "English", country: "France", relevance: 0, ...extra,
  };
};
const sizes = (titles: string[]): number[] => groupStories(titles.map((t) => report(t))).map((s) => s.articles.length);

describe("grouping headlines", () => {
  it("joins reports of one event, whatever the outlet adds", () => {
    assert.deepEqual(
      sizes([
        "Russia and Ukraine accuse each other of violating Christmas ceasefire",
        "SpaceX says satellite speed restrictions in Ukraine are tied to drone warfare use",
        "Ukraine and Russia accuse each other of breaching holiday ceasefire | Daily News",
        "SpaceX says satellite speed restrictions in Ukraine tied to drone warfare use - CBC News",
      ]),
      [2, 2],
    );
  });

  it("does not combine separate events based solely on the same holiday", () => {
    assert.deepEqual(sizes(["Boxing Day sales", "Boxing Day hours", "Boxing Day heartbreak"]), [1, 1, 1]);
    assert.deepEqual(sizes(["Christmas Eve concerts", "Christmas Eve crash"]), [1, 1]);
    assert.deepEqual(sizes(["New Year’s Day parade", "New Year's Day accident"]), [1, 1]);
    assert.deepEqual(sizes(["Heavy rain cuts Boxing Day footfall in London", "Boxing Day footfall falls in London amid heavy rain"]), [2]);
    assert.ok(headlineWords("World boxing title fight postponed").has("boxing"));
  });

  it("does not join stories that share only the searched word", () => {
    assert.deepEqual(
      sizes(["Bitcoin price falls below support", "Miners leave bitcoin for artificial intelligence", "City accepts bitcoin for parking fines"]),
      [1, 1, 1],
    );
  });

  it("keeps apart events that only share a place, a stock phrase or a kind", () => {
    const apart = [
      ["M2.7 earthquake strikes near Santa Cruz, Chile", "1906 Santa Cruz hurricane"],
      ["M2.5 earthquake strikes near Pica, Chile", "M3.2 earthquake strikes near Pica, Chile"],
      ["Winter Haven woman charged with attempted murder", "Winter Haven shooting suspect in custody"],
      ["Juvenile hospitalized after possible accidental shooting in Circleville", "Man hospitalized after accidental shooting in Reisterstown"],
      ["Tag: Weather – NBC 7 San Diego", "Tag: San Diego weather – NBC 7 San Diego"],
    ];
    for (const pair of apart) assert.deepEqual(sizes(pair), [1, 1], pair[0]);
  });

  it("allows for corrected figures, unless the reports are days apart", () => {
    const quakes = ["Japan issues advisory after 7.4 earthquake off Hokkaido", "Advisory in Japan after 7.2 earthquake off Hokkaido"];
    assert.deepEqual(sizes(quakes), [2]);
    assert.equal(groupStories(quakes.map((t, i) => report(t, { seenAt: i * 5 * 86_400_000 }))).length, 2);
  });

  it("compares scripts without spaces, and leaves short headlines alone", () => {
    assert.deepEqual(sizes(["日本の北部で強い地震が発生", "日本の北部で強い地震、津波注意報", "中国の経済成長が減速"]), [2, 1]);
    assert.deepEqual(sizes(["Live", "Live", "Sport"]), [2, 1]);
    assert.deepEqual(sizes(["", "?!"]), [1, 1]);
    assert.deepEqual([...headlineWords("The chips | Outlet of the chips")], ["chip", "outlet"]);
  });

  it("describes the story, and keeps its key when newer reports arrive", () => {
    const old = [
      report("Dam bursts near northern town after storm", { country: "Peru", seenAt: 5 }),
      report("Dam bursts near northern town after storm", { country: "Chile", seenAt: 9, image: "https://x/" }),
      report("Storm: dam bursts near a northern town", { country: "", seenAt: 7 }),
    ];
    const [story] = groupStories(old);
    assert.deepEqual([story?.outlets, story?.countries, story?.lead.country], [3, 2, "Chile"]);
    assert.deepEqual(story?.articles.map((a) => a.seenAt), [9, 7, 5]);
    const [later] = groupStories([report("Dam bursts near northern town after storm", { seenAt: 20 }), ...old]);
    assert.equal(later?.key, story?.key);
    assert.equal(later?.articles.length, 4);
  });
});

describe("top stories", () => {
  const places = ["France", "Peru", "Chile", "Kenya", "Japan", "India"];
  const spread = (titles: string[], countries = places): Article[] =>
    places.map((_, i) => report(titles[i % titles.length] ?? "", { country: countries[i % countries.length] ?? "" }));

  it("separates similar local incidents in different countries in both grouping passes", async () => {
    const a = "Several killed in crowd crush in northern Nigeria, local officials confirm";
    const b = "Several killed in crowd crush in Cameroon, local officials confirm";
    const articles = [...spread([a]), ...spread([b])];
    assert.deepEqual(groupStories(articles).map((s) => s.articles.length), [6, 6]);
    const { top } = await topStories(articles);
    assert.equal(top.length, 2);
    for (const group of top) assert.equal(new Set(group.map((r) => r.title)).size, 1);
    assert.deepEqual((await topStories([...spread([a]).slice(0, 3), ...spread([b]).slice(0, 4)])).top, []);
  });

  it("leaves unrelated annual recaps out of current coverage", async () => {
    const { top } = await topStories(spread(["County political review of the year part two", "January 2026 year in review"]));
    assert.deepEqual(top, []);
  });

  it("does not merge separate sets of reports that share just a holiday", async () => {
    const articles = [...spread(["Boxing Day sales"]), ...spread(["Boxing Day heartbreak"])];
    const { top } = await topStories(articles);
    assert.equal(top.length, 2);
    for (const group of top) assert.equal(new Set(group.map((a) => a.title)).size, 1);
  });

  it("excludes subscription offers before ranking while preserving genuine retail and media coverage", async () => {
    const retail = "Heavy rain depresses Boxing Day sales at London shops";
    const ad = retail + " – subscribe to the Herald for just £6 for six months";
    const mixed = spread([retail]);
    mixed.unshift(report(ad), report("Boxing Day sale - subscribe to the Herald for just £6 for six months"));
    const { top, sections } = await topStories(mixed);
    assert.equal(top.length, 1);
    assert.deepEqual(top[0]?.map((a) => a.title), Array(6).fill(retail));
    assert.ok(Object.values(sections).flat(2).every((a) => a.title === retail));
    assert.equal((await topStories(spread([ad]))).top.length, 0);
    assert.equal((await topStories(spread(["The top business stories of 2026"]))).top.length, 0);
    assert.equal((await topStories(spread(["Fewer readers subscribe to daily newspapers as prices reach £6"]))).top.length, 1);
  });

  it("puts wide coverage first, and leaves out what only one country or site prints", async () => {
    const { top } = await topStories([
      ...spread(["Governor opens new county library downtown"], ["Peru"]),
      ...Array.from({ length: 9 }, () => report("Apartment listings near central station today", { domain: "one.example" })),
      ...spread(["Quake topples historic bridge in capital"], ["France", "Peru", "Chile"]),
      ...spread(["Court bans smart glasses over privacy fears", "Smart glasses banned by court over privacy", "Privacy fears: court bans smart glasses sale"]),
    ]);
    assert.deepEqual(top.map((s) => /glasses|bridge/.exec(s[0]?.title ?? "")?.[0]), ["glasses", "bridge"]);
  });

  it("gives repeated publication some weight without letting a wire copy outrank distinct reports", () => {
    const same = spread(["Governor opens a new library"]);
    const varied = spread(["City library opens", "Governor opens library", "New library welcomes readers"]);
    assert.ok(reach(same, 3) > reach(same.slice(0, 3), 3));
    assert.ok(reach(same, 3) < reach(varied, 3));
    assert.equal(reach([{ ...same[0]!, title: "Another update" }, ...same], 3), reach(same, 3));
  });

  it("leaves invitations to lead lawsuits out of the front page but keeps news of a filing", async () => {
    const { top } = await topStories([
      ...spread(["ACME investors have opportunity to lead ACME securities fraud lawsuit"]),
      ...spread(["Investors file new lawsuit after port collapse"]),
    ]);
    assert.equal(top.length, 1);
    assert.match(top[0]![0]!.title, /file new lawsuit/);
  });

  it("joins stories told in different words", async () => {
    const noise = places.flatMap((p) => spread([`${p} minister resigns amid budget dispute ${p}`]));
    const { top } = await topStories([
      ...noise,
      ...spread(["Floods kill 115 people in Congo capital Kinshasa"]),
      ...spread(["Congo capital Kinshasa counts victims as floods recede"]),
    ]);
    const floods = top.filter((s) => s.some((a) => a.title.includes("Kinshasa")));
    assert.equal(floods.length, 1);
    assert.equal(floods[0]?.length, 12);
  });

  it("counts an outlet once, and skips greetings and listings", async () => {
    const twice = spread(["Volcano erupts on remote southern island"]).flatMap((a) => [a, { ...a, url: `${a.url}2` }]);
    const { top } = await topStories([...twice, ...spread(["Merry Christmas"]), ...spread(["Daily Horoscope for all twelve signs"]), ...spread(["December 24th, 2026"])]);
    assert.deepEqual(top.map((s) => s.length), [6]);
  });
});
