import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Archive } from "../src/server/archive.ts";
import { Store } from "../src/server/store.ts";
import { TopStories } from "../src/server/top.ts";
import { configuredBriefing, summaryEdition } from "../src/server/briefing.ts";
import { material, synthesis } from "../src/server/openrouter.ts";
import { briefingSources } from "../src/shared/briefing.ts";
import { idOf } from "../src/shared/links.ts";
import type { Article } from "../src/shared/types.ts";

const config = { SUMMARY_MODE: "openrouter", OPENROUTER_API_KEY: "test-credential" };
const ferry: Article = {
  title: "Flooding shuts harbour and forces ferry cancellations",
  summary: "Ferry services are suspended until Friday. Officials say a damaged gate may have…",
  domain: "press.test", url: "https://press.test/article?query=private",
  seenAt: null, image: null, language: "English", country: "", relevance: 1,
};
const school = { ...ferry, title: "School buses rerouted", url: "https://news.test/local", domain: "news.test",
  summary: "The school district has rerouted 12 buses." };
const first = idOf(ferry.url);
const second = idOf(school.url);
const sentence = "Flooding has halted ferry crossings at the harbour until Friday.";
const reply = (text: string, sources = [1]) => Response.json({ choices: [
  { finish_reason: "stop", message: { content: JSON.stringify({ points: [{ text, sources }] }) } },
] });

describe("OpenRouter news summaries", () => {
  it("checks only the fixed private key endpoint and blocks automatic and reader calls on exhaustion", async (t) => {
    const calls: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
      calls.push(String(url));
      assert.equal(options.method, "GET");
      assert.equal(options.redirect, "error");
      assert.equal(new Headers(options.headers).get("Authorization"), "Bearer " + config.OPENROUTER_API_KEY);
      return Response.json({ data: { free_model_daily_requests: { limit: 1000, remaining: 0 }, label: "private" } });
    });
    const service = configuredBriefing(config)!;
    await service.quota.refresh();
    assert.ok(service.quota.wait("front", 30, 0) > 0);
    await assert.rejects(service.writeArticle({}, AbortSignal.timeout(1000)), /temporarily unavailable/);
    assert.deepEqual(calls, ["https://openrouter.ai/api/v1/key"]);
  });

  it("can add a useful excerpt from a publisher with the same wire headline", () => {
    const lead = { ...ferry, summary: "" };
    const detail = { ...school, title: lead.title, summary: ferry.summary };
    const copy = { ...detail, domain: "wire.test", url: "https://wire.test/ferry" };
    assert.deepEqual(briefingSources(lead, [lead, detail, copy]), [lead, detail]);
  });

  it("requires an explicit free mode, a dedicated key and a fixed provider", () => {
    assert.equal(configuredBriefing({ OPENROUTER_API_KEY: "unused" }), null);
    assert.throws(() => configuredBriefing({ SUMMARY_MODE: "openrouter", SUMMARY_API_KEY: "other-key" }));
    assert.throws(() => configuredBriefing({ ...config, SUMMARY_URL: "https://other.test" }));
    assert.throws(() => configuredBriefing({ ...config, SUMMARY_MODEL: "paid" }));
    const folder = mkdtempSync(join(tmpdir(), "gdelt-credential-"));
    try {
      writeFileSync(join(folder, "openrouter-api-key"), "test-credential\n", { mode: 0o600 });
      const service = configuredBriefing({ SUMMARY_MODE: "openrouter", CREDENTIALS_DIRECTORY: folder })!;
      assert.equal(service.router, true);
      assert.equal(service.local, false);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it("resolves every report in a live group and removes it from the index on refresh", async (t) => {
    const now = Date.UTC(2026, 11, 1, 12);
    const store = new Store(":memory:");
    t.after(() => store.close());
    const reports = ["France", "Kenya", "Japan", "Peru", "Chile", "India"].map((country, i) => ({
      ...ferry, domain: `news${i}.test`, url: `https://news${i}.test/port`, country,
    }));
    store.add(now - 900_000, reports);
    const archive = new Archive(store, () => now);
    const removed = new Set<string>();
    const edition = new TopStories(archive, (a) => !removed.has(a.url));
    const first = idOf(reports[0]!.url);
    const second = idOf(reports[1]!.url);
    const group = await edition.reportsFor(first);
    assert.equal(group.length, reports.length);
    assert.deepEqual(group, (await edition.get(null))?.stories[0]);
    assert.deepEqual(await edition.reportsFor(second), group);
    removed.add(reports[0]!.url);
    await edition.refresh();
    assert.deepEqual(await edition.reportsFor(first), []);
    assert.equal((await edition.reportsFor(second)).length, reports.length - 1);
  });

  it("uses the reader’s live edition or the archived selection without mixing separate stories", async () => {
    const old = { ...ferry, url: "https://press.test/earlier" };
    const earlier = idOf(old.url);
    const page = async () => [old, school];
    assert.deepEqual(await summaryEdition([first], [ferry, school], () => assert.fail()), [ferry]);
    assert.deepEqual(await summaryEdition([second, earlier], [ferry, school], page), [old, school]);
    assert.deepEqual(await summaryEdition([first, earlier], [ferry], page), [ferry]);
    assert.deepEqual(await summaryEdition(["removed"], [ferry], page), []);
  });

  it("enforces the free route at the article transport boundary even if writer options change", async (t) => {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
      calls++;
      assert.equal(String(url), "https://openrouter.ai/api/v1/chat/completions");
      assert.equal(options.redirect, "error");
      const body = JSON.parse(String(options.body));
      assert.equal(body.model, "openrouter/free");
      assert.equal(body.models, undefined);
      assert.equal(body.plugins, undefined);
      assert.equal(body.provider.sort, "latency");
      assert.deepEqual(body.provider.max_price, { prompt: 0, completion: 0, request: 0 });
      assert.doesNotMatch(String(options.body), /test-credential/);
      return reply(sentence);
    });
    const service = configuredBriefing(config)!;
    await service.writeArticle({
      model: "another-route", models: ["other"], provider: { max_price: { prompt: 5 } }, plugins: [{}],
      messages: [{ role: "user", content: "Public source" }],
    }, AbortSignal.timeout(1000));
    assert.equal(calls, 1);
  });

  it("sends only public material to the free route, coalesces clicks and rechecks source access on cache hits", async (t) => {
    const calls: { endpoint: string; options: RequestInit }[] = [];
    t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
      calls.push({ endpoint: String(url), options });
      return reply(sentence);
    });
    const service = configuredBriefing(config)!;
    const request = () => service.summarize([first, "gone"], [ferry, school]);
    const [a, b] = await Promise.all([request(), request()]);
    assert.deepEqual(a, { points: [{ text: sentence, sources: [first] }], reviewed: [first] });
    assert.deepEqual(b, a);
    assert.deepEqual(await service.summarize([first], [ferry]), a);
    await assert.rejects(service.summarize([first], []), /no longer available/);
    await assert.rejects(service.summarize([first, first], [ferry]), /different reports/);
    await assert.rejects(service.summarize([first], [{ ...ferry, summary: "" }]), /Only a headline/);
    assert.equal(calls.length, 1);
    const { endpoint, options } = calls[0]!;
    assert.equal(endpoint, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(options.redirect, "error");
    assert.equal(new Headers(options.headers).get("Authorization"), "Bearer test-credential");
    const raw = String(options.body);
    assert.doesNotMatch(raw, /private|test-credential|news\.test|damaged gate/);
    const body = JSON.parse(raw);
    assert.equal(body.model, "openrouter/free");
    assert.equal(body.provider.sort, "latency");
    assert.deepEqual(body.provider.max_price, { prompt: 0, completion: 0, request: 0 });
    assert.deepEqual(JSON.parse(body.messages[1].content), [
      { number: 1, publisher: "press.test", headline: ferry.title, excerpt: "Ferry services are suspended until Friday." },
    ]);
  });

  it("rejects copied headlines, clipped excerpts, invented links and figures absent from the cited report", () => {
    const reports = material([ferry, school]);
    for (const text of [
      ferry.title + "!", "FERRY SERVICES ARE SUSPENDED until Friday.", "Harbour traffic is halted. https://other.test",
      "Flooding has disrupted the journeys of 12 ferry passengers.",
    ]) assert.throws(() => synthesis({ points: [{ text, sources: [first] }] }, reports));
    assert.deepEqual(synthesis({ points: [sentence, sentence, school.summary].map((text) => ({ text, sources: [first] })) }, reports).points,
      [{ text: sentence, sources: [first] }]);
  });

  it("discards station descriptions while preserving dated updates and dropping unfinished trailing clauses", () => {
    const dated = "LONDON, Dec. 26 (Wire) -- Ferry crossings will resume on Friday, while officials…";
    const promo = "ABC provides local news, weather forecasts and alerts, traffic updates, and sports.";
    const [one, two] = material([{ ...ferry, summary: dated }, { ...school, summary: promo }]);
    assert.equal(one?.summary, dated.split(", while")[0]);
    assert.equal(two?.summary, "");
  });

  it("applies figure, qualification and within-paragraph checks to short summaries too", () => {
    const reports = [{ ...ferry, summary: "The accident killed at least three people and injured nine, port officials said." }];
    const check = (text: string) => synthesis({ points: [{ text, sources: [first] }] }, reports);
    assert.throws(() => check("Officials confirmed that three people died at the harbour."));
    assert.throws(() => check("Nine people died after the accident at the harbour."));
    assert.throws(() => check("Crossings stopped across the bay.],[Passengers waited onshore."));
    assert.throws(() => check("All the passengers waited on the pier for news. All the passengers waited on the pier for news."));
    assert.ok(check("At least 3 people died in the accident, according to the port."));
  });

  it("does not attach an announcement date to a different weekday in the fallback summary", () => {
    const sources = [{ ...ferry, title: "Repairs finished at harbour", summary:
      "On Sunday (Dec 27) the operator announced it had restored service on Saturday." }];
    const run = (text: string) => synthesis({ points: [{ text, sources: [first] }] }, sources);
    assert.throws(() => run("The harbour opened again on Saturday, Dec. 27, according to the operator."));
    assert.ok(run("On Sunday, Dec. 27 the ferry operator announced that boats were running again."));
  });

  it("does not pick a disputed day from a single citation for a standalone summary", () => {
    const sources = [{ ...ferry, summary: "Pat Gale will reach Halifax on Tuesday." },
      { ...school, summary: "Pat Gale is expected to arrive in Halifax on Wednesday." }];
    const run = (text: string) => synthesis({ points: [{ text, sources: [first] }] }, sources);
    assert.throws(() => run("Gale plans a Tuesday arrival in Halifax to see the port."));
    assert.ok(run("Gale plans to travel to Halifax during the visit."));
  });

  it("does not present third-party estimates as confirmed loss amounts in short briefs", () => {
    const sources = [{ ...ferry, title: "Harbour company loses $4 million",
      summary: "Accounting staff flagged about $4 million in suspicious transfers." }];
    const run = (text: string) => synthesis({ points: [{ text, sources: [first] }] }, sources);
    assert.throws(() => run("The port says thieves took $4 million from its accounts."));
    assert.ok(run("Auditors questioned unusual withdrawals worth roughly $4 million from company accounts."));
  });

  it("checks written quantities and suppresses conflicting totals from separate points", () => {
    const reports = [
      { ...ferry, summary: "Rescuers found at least one person dead and 14 injured." },
      { ...school, title: "Harbour latest", summary: "Two passengers died when the harbour flooded." },
    ];
    const text = "The harbour flood killed at least 1 person and left another 14 with injuries.";
    const extra = "The flooding at the port killed two ferry passengers.";
    const points = [{ text, sources: [first] }, { text: extra, sources: [second] }];
    assert.deepEqual(synthesis({ points }, reports).points.map((p) => p.text), [text]);
    assert.throws(() => synthesis({ points: [{ text: extra, sources: [first] }] }, reports));
  });

  it("links to the report that supplied an additional detail absent from the main citation", () => {
    const reports = [ferry, { ...school, summary: "Engineers identified serious structural damage near the dock." }];
    const text = "Ferries will stay in port through the week following structural damage at the dock.";
    const result = synthesis({ points: [{ text, sources: [first] }] }, reports);
    assert.deepEqual(result.points[0]?.sources, [first, second]);
  });

  it("rejects lightly edited copies even when spelling and connecting words differ", () => {
    const summary = "Workers reopened the north harbour after removing debris from the ferry lane and checking the safety of all passengers.";
    const text = "Workers reopened the north harbor after removing debris from the ferry lane and verifying the safety of all passengers.";
    assert.throws(() => synthesis({ points: [{ text, sources: [first] }] }, [{ ...ferry, summary }]), /distinct/);
  });

  it("retries an echo once and never substitutes a headline for failed generation", async (t) => {
    let calls = 0;
    const formats: string[] = [];
    t.mock.method(globalThis, "fetch", async (_: URL, options: RequestInit) => {
      formats.push(JSON.parse(String(options.body)).response_format.type);
      return ++calls === 2 ? reply(sentence) : reply(ferry.title);
    });
    const service = configuredBriefing(config)!;
    assert.equal((await service.summarize([first], [ferry])).points[0]?.text, sentence);
    assert.equal(calls, 2);
    assert.deepEqual(formats, ["json_object", "json_schema"]);
    await assert.rejects(service.summarize([first, second], [ferry, school]), /distinct/);
    assert.equal(calls, 4);
  });

  it("discards bad citations and keeps provider errors and credentials private", async (t) => {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => ++calls === 1 ? reply(sentence, [2])
      : new Response("provider detail with test-credential", { status: 429 }));
    const service = configuredBriefing(config)!;
    await assert.rejects(service.summarize([first], [ferry]), (error: Error) => {
      assert.doesNotMatch(error.message, /provider detail|test-credential/);
      return /temporarily unavailable/.test(error.message);
    });
    assert.equal(calls, 2);
  });
});
