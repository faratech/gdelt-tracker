import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Editions } from "../src/server/desk/editions.ts";
import { NewsDesk } from "../src/server/desk/newsroom.ts";
import { reporter, Unpublished, type Complete } from "../src/server/desk/writer.ts";
import { ARTICLE_CALL_LIMIT } from "../src/server/freeQuota.ts";
import { NewsError } from "../src/server/gdelt.ts";
import { article, decisionResponse, evidence, headline, pageText, sampleReport, submission } from "./deskFixtures.ts";

const material = [evidence(article(1)), evidence(article(2))];
const fresh = new Set(material.map((m) => m.source.id));
const replace = { text: "The operator scheduled another inspection of the passenger terminal for Friday. Shipyard officials set the date after reading the earlier report.", sources: [2] };
const valid = { next_1: replace };
const approval = { decision: "publish", headline, fixes: [] };
type Cases = Record<string, { claim: string; evidence: string[] }>;
type Step = (request: Record<string, unknown>) => unknown;
const check = (...failed: string[]): Step => (request) => decisionResponse(body(request), failed);
const held = (category: string) => (e: unknown) => e instanceof Unpublished && e.category === category;
const body = (request: Record<string, unknown>) => JSON.parse((request.messages as {content:string}[])[1]!.content);
const script = (...answers: unknown[]) => {
  const calls: string[] = [];
  const requests: Record<string, unknown>[] = [];
  const complete: Complete = async (request) => {
    calls.push((request.response_format as {json_schema?: {name:string}}).json_schema?.name ?? "retry");
    requests.push(request);
    const value = answers.shift();
    if (value instanceof Error) throw value;
    if (value === undefined) throw new Error("Unexpected extra call");
    const answer = typeof value === "function" ? value(request) : value;
    return typeof answer === "string" ? answer : JSON.stringify(answer);
  };
  return { write: reporter(complete), calls, requests };
};

describe("revision before publication", () => {
  it("holds a second rejection even if only a different, previously supported claim now fails", async () => {
    for (const term of ["passenger terminal", "Passengers returned"]) {
      const { write, calls } = script(submission(), approval, check("small boats"), valid, check(term));
      await assert.rejects(write(material, null, fresh), held("insufficient_evidence"));
      assert.deepEqual(calls.slice(2), ["publication_check", "article_revision", "publication_check"]);
    }
  });

  it("stops missing, duplicate, unrelated, unsupported, uncited and uncorrected edits at the desk", async () => {
    const ignored = { text: "Another visit was planned. " + submission().next[0]!.text, sources: [2] };
    const cases: [unknown, string][] = [
      [{}, "revision_format"], ["null", "revision_format"],
      [`{"next_1":null,"next_1":${JSON.stringify(replace)}}`, "revision_format"],
      [{ ...valid, matters_1: replace }, "revision_format"],
      [{ next_1: { ...replace, data: "new" } }, "revision_format"],
      ...[[], [0], ["2"], [3], [1, 1]].map((sources): [unknown, string] =>
        [{ next_1: { ...replace, sources } }, "revision_format"]),
      [{ next_1: { ...replace, text: "" } }, "revision_withheld"],
      [{ next_1: ignored }, "revision_unchanged"],
      [{ next_1: { ...replace, text: "The authority assigned 892 inspectors to examine the waterfront and assess the damage to the landing. The work will start on Friday." } }, "figures"],
      [{ next_1: { ...replace, text: material[1]!.text.split("\n")[0]! } }, "overlap"],
      [{ next_1: { ...replace, text: "Read the details on https://outlet2.example/" } }, "validation"],
    ];
    for (const [edit, category] of cases) {
      const { write, calls } = script(submission(), approval, check("small boats"), edit, check());
      await assert.rejects(write(material, null, fresh), held(category), JSON.stringify(edit));
      assert.equal(calls.length, 4);
    }
  });

  it("does not let the writer move a disputed sentence into another returned paragraph", async () => {
    const original = submission();
    const edits = { matters_1: original.next[0], next_1: original.matters[0] };
    const { write, calls } = script(original, approval, check("small boats", "direct crossing"), edits, check());
    await assert.rejects(write(material, null, fresh), held("revision_unchanged"));
    assert.equal(calls.length, 4);
  });

  it("will accept a corrected citation only after verifying the sentence against the replacement source", async () => {
    const next_1 = { ...submission().next[0]!, sources: [1] };
    const { write, requests } = script(submission(), approval, check("small boats"), { next_1 }, check());
    const result = await write(material, null, fresh);
    assert.deepEqual(result?.body.next[0]!.sources, [material[0]!.source.id]);
    const cases: Cases = body(requests[4]!);
    const item = Object.values(cases).find((c) => c.claim.includes("small boats"))!;
    assert.ok(item.evidence.every((v) => v.startsWith("outlet1.example:")));
  });

  it("rejects incomplete, contradictory and duplicate notes and never retries a valid hold without feedback", async () => {
    for (const problem of ["", "unclear", "x".repeat(501), "Read https://not-an-outlet.example"]) {
      const invalid: Step = (request) => {
        const cases: Cases = body(request);
        const result = decisionResponse(cases, ["small boats"]);
        result[Object.keys(cases).find((n) => cases[n]!.claim.includes("small boats"))!]!.problem = problem;
        return result;
      };
      const { write, calls } = script(submission(), approval, invalid, check());
      await assert.rejects(write(material, null, fresh), held("insufficient_evidence"));
      assert.equal(calls.length, 3);
    }
    const contradictory: Step = (request) => {
      const result = decisionResponse(body(request));
      result.c1 = { verdict: "supported", phrase: "wrong", problem: "", fix: "Delete this headline." };
      return result;
    };
    const duplicate: Step = (request) => JSON.stringify(decisionResponse(body(request))).replace('"problem":', '"probl\\u0065m":"lost","problem":');
    for (const broken of [contradictory, duplicate]) {
      const { write, calls } = script(submission(), approval, broken, broken);
      await assert.rejects(write(material, null, fresh), held("decision_format"));
      assert.equal(calls.length, 4);
    }
  });

  it("refuses to send feedback about one sentence under a different sentence's key", async () => {
    const incorrect: Step = (request) => {
      const cases: Cases = body(request);
      const results = decisionResponse(cases, ["small boats"]);
      const key = Object.keys(cases).find((n) => cases[n]!.claim.includes("small boats"))!;
      results[key].phrase = "Crews are due back on Friday";
      return results;
    };
    const { write, calls } = script(submission(), approval, incorrect, check());
    await assert.rejects(write(material, null, fresh), held("insufficient_evidence"));
    assert.equal(calls.length, 3);
  });

  it("checks corrections to location, summary and background, including the old draft's other paragraphs", async () => {
    const sources = structuredClone(material);
    sources[0]!.text += " Service at the harbour in Halifax, Canada, resumed on Monday.";
    const first = {
      ...submission(),
      location: { text: "Halifax, Canada", sources: [1] },
      summary: { text: "In Halifax, Canada, commuters have their ferry back after an extended interruption for repairs.", sources: [1] },
      background: [{ text: "The ferry was out of use while workers examined the sea wall.", sources: [2] }],
    };
    first.happened[0]!.text += " The port serves Halifax, Canada.";
    const revised = {
      location: { text: "Halifax, Canada", sources: [1, 2] },
      summary: { text: "Commuters in Halifax, Canada, can cross the harbour directly again after crews repaired the landing.", sources: [1] },
      background_1: { text: "The inspection of the railings was completed before the operator resumed service.", sources: [2] },
    };
    sources[1]!.text += " The ferry terminal is in Halifax, Canada.";
    const { write, requests } = script(first, approval, check("Event site", "extended interruption", "out of use"), revised, check());
    const result = await write(sources, null, fresh);
    assert.deepEqual(Object.keys(body(requests[3]!).corrections).sort(), ["background_1", "location", "summary"]);
    assert.equal(result?.body.location?.sources.length, 2);
    assert.equal(result?.body.summary?.text, revised.summary.text);
    assert.equal(result?.body.background?.[0]?.text, revised.background_1.text);
    assert.doesNotMatch(JSON.stringify(body(requests[4]!)), /out of use|extended interruption/u);
  });

  it("enforces fresh sources on a corrected update and checks its note again", async () => {
    const first = { ...submission(), change: { text: "Engineers completed the full inspection of the terminal.", sources: [2] } };
    first.happened[0]!.text += " Inspectors are planning another visit.";
    for (const n of [1, 2]) {
      const change = { text: "The shipyard arranged for inspectors to return on Friday.", sources: [n] };
      const { write, requests } = script(first, approval, check("full inspection"), { change }, check());
      const attempt = write(material, sampleReport(), new Set([material[1]!.source.id]));
      if (n === 1) await assert.rejects(attempt, held("revision_format"));
      else {
        assert.equal((await attempt)?.change?.text, change.text);
        assert.deepEqual(body(requests[3]!).reports.map((r: {newMaterial:boolean}) => r.newMaterial), [false, true]);
        assert.equal(Object.values<Cases[string]>(body(requests[4]!)).at(-1)!.claim, change.text);
      }
    }
  });

  it("checks a proposed geographic label against its citations and omits unsupported expansions", async () => {
    const stories = structuredClone(material);
    const hints = new Map(stories.map((m) => [m.source.id, [["Beirut", "LE"] as [string, string]]]));
    const first = submission();
    first.happened[0]!.text = "The terminal is near Beirut. " + first.happened[0]!.text;
    for (const country of ["", ", Lebanon"]) {
      const { write, requests } = script(first, approval, check());
      const inputs = stories.map((m) => ({ ...m, text: m.text + " The crossing is near Beirut" + country + "." }));
      const result = await write(inputs, null, fresh, [], hints);
      assert.equal(result?.body.location?.text, country ? "Near Beirut, Lebanon" : undefined);
      const cases: Cases = body(requests[2]!);
      const site = Object.values(cases).find((c) => c.claim.startsWith("Event site"));
      assert.equal(site?.claim, country ? "Event site or affected area: Near Beirut, Lebanon" : undefined);
    }
  });

  it("never exposes a pending or rejected correction through the report or archive and freezes checked locations", async (t) => {
    const sources = [article(1), article(2)];
    const first = submission();
    first.happened[0]!.text = "The terminal is near Beirut. " + first.happened[0]!.text;
    for (const approve of [false, true]) {
      const editions = new Editions(":memory:");
      t.after(() => editions.close());
      const recheck = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let checks = 0;
      const hints = new Map<string, [string, string][]>();
      const write = reporter(async (request) => {
        const stage = (request.response_format as {json_schema:{name:string}}).json_schema.name;
        if (stage === "news_report") return JSON.stringify(first);
        if (stage === "review") return JSON.stringify(approval);
        if (stage === "article_revision") return JSON.stringify(valid);
        if (++checks === 1) return JSON.stringify(check("small boats")(request));
        recheck.resolve();
        await release.promise;
        return JSON.stringify((approve ? check() : check("another inspection"))(request));
      });
      const desk = new NewsDesk({ editions, allowed: () => true, write, places: () => hints,
        read: async (a) => ({ paragraphs: pageText(a), published: null }) });
      const pending = desk.request("port", sources);
      await recheck.promise;
      assert.equal(desk.get("port"), null);
      assert.deepEqual(desk.latest(20), []);
      release.resolve();
      if (approve) {
        const result = await pending;
        assert.equal(result?.next[0]?.text, replace.text);
        assert.equal(desk.latest(20).length, 1);
        assert.doesNotMatch(JSON.stringify(editions.get("port")), /small boats|Evidence omits|Remove or correct|museum|railway/iu);
        for (const s of result!.sources) hints.set(s.id, [["Beirut", "LE"]]);
        assert.equal(desk.get("port")?.location, null);
      } else {
        await assert.rejects(pending, held("insufficient_evidence"));
        assert.equal(editions.get("port"), null);
        assert.deepEqual(desk.latest(20), []);
      }
      assert.equal(checks, 2);
    }
  });

  it("uses at most one spare call and requires a valid recheck after any earlier repair or malformed response", async () => {
    for (const early of [false, true]) {
      const { write, calls } = script(submission(), ...(early ? ["{}"] : []), approval, check("small boats"), valid, "{}", check());
      const result = write(material, null, fresh);
      if (early) await assert.rejects(result, held("decision_format"));
      else assert.ok(await result);
      assert.equal(calls.length, 6);
      assert.equal(calls.at(-1), "publication_check");
    }
  });

  it("gives a late numerical repair only its cited evidence and still reserves the complete revision loop", async () => {
    const first = submission();
    const text = first.happened[1]!.text;
    const fix = { paragraph: 2, sources: [2], text: text + " The detour cost 9300 dollars." };
    const edits = { edit_1: { full: text, short: text } };
    const { write, calls, requests } = script(first, "{}", { ...approval, fixes: [fix] }, edits,
      check("small boats"), valid, check());
    const result = await write(material, null, fresh);
    assert.equal(result?.body.happened[1]?.text, text);
    const repair = body(requests[3]!).edit_1;
    assert.ok(repair.unsupported.includes("9300"));
    assert.match(repair.evidence.join(" "), /outlet2\.example/u);
    assert.doesNotMatch(repair.evidence.join(" "), /outlet1\.example/u);
    assert.deepEqual(calls.slice(3), ["rewrite", "publication_check", "article_revision", "publication_check"]);
    assert.equal(calls.length, ARTICLE_CALL_LIMIT);
  });

  it("resumes a rate-limited revision or recheck without treating the interrupted step as success", async () => {
    for (const before of [false, true]) {
      const busy = new NewsError("upstream_busy", "Paused", 60);
      const { write, calls } = script(submission(), approval, check("small boats"), ...(before ? [busy, valid] : [valid, busy]), check());
      await assert.rejects(write(material, null, fresh), (e) => e === busy);
      assert.equal((await write(material, null, fresh))?.body.next[0]?.text, replace.text);
      assert.equal(calls.length, 6);
      assert.equal(calls.at(-1), "publication_check");
    }
  });
});
