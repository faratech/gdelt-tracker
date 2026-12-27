import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checksFor, decide } from "../src/server/desk/decision.ts";
import { ReviewError } from "../src/server/desk/review.ts";
import { reporter, Unpublished, type Complete, type Draft } from "../src/server/desk/writer.ts";
import { NewsError } from "../src/server/gdelt.ts";
import { article, bodyFor, evidence, headline, submission } from "./deskFixtures.ts";

const inputs = [evidence(article(1)), evidence(article(2))];
const fresh = new Set(inputs.map((p) => p.source.id));
const sources = inputs.map((p) => p.source);
const story = (): Draft => ({
  body: {
    ...bodyFor(sources),
    location: { text: "Halifax, Canada", sources: [sources[0]!.id] },
    summary: { text: "The ferry is back in service. Workers will check the dock on Friday.", sources: [sources[1]!.id] },
  },
  change: { text: "The first passengers have crossed the harbour.", sources: [sources[0]!.id] },
});

type Cases = Record<string, { claim: string; evidence: string[]; context?: string }>;
const cases = (body: Record<string, unknown>): Cases => JSON.parse((body.messages as {content: string}[])[1]!.content);
const verdict = (items: Cases, withhold = ""): string => JSON.stringify(Object.fromEntries(Object.entries(items)
  .map(([id, { claim }]) => [id, claim.includes("approved the museum") || (withhold && claim.includes(withhold)) ? "hold" : "supported"])));
const reason = (value: string) => (e: unknown) => e instanceof ReviewError && e.reason === value;
const decisionFormat = (req: Record<string, unknown>) =>
  (req.response_format as { json_schema: { name: string } }).json_schema?.name === "publication_check";

describe("publication evidence decisions", () => {
  it("checks every sentence, including the display copy and update, with only its own citations", async () => {
    const draft = story();
    const checks = checksFor(draft, inputs);
    assert.equal(checks.filter((p) => p.expected).length, 2);
    assert.deepEqual(checks.filter((p) => p.kind === "summary").map((p) => p.claim),
      ["The ferry is back in service.", "Workers will check the dock on Friday."]);
    assert.equal(checks.filter((p) => p.kind === "body" && !p.expected).length, 8);
    const actual = await decide(async (request) => {
      assert.equal(request.model, "openrouter/free");
      assert.deepEqual((request.provider as { max_price: object }).max_price, { prompt: 0, completion: 0, request: 0 });
      assert.ok(decisionFormat(request));
      const items = cases(request);
      const byClaim = (text: string) => Object.values(items).find((p) => p.claim.includes(text))!;
      assert.ok(byClaim("Halifax").evidence.every((s) => s.startsWith("outlet1.example:")));
      assert.ok(byClaim("back in service").evidence.every((s) => s.startsWith("outlet2.example:")));
      assert.ok(byClaim("first passengers").evidence.every((s) => s.startsWith("outlet1.example:")));
      assert.ok(byClaim("Workers will check").context?.includes("ferry"));
      assert.ok(!JSON.stringify(items).includes("https://"));
      assert.ok(!JSON.stringify(items).includes('"expected"'));
      return verdict(items);
    }, draft, inputs);
    assert.deepEqual(actual, draft);
    assert.ok(!JSON.stringify(actual).includes("museum"));
  });

  it("finds a late relevant sentence, never uses a headline alone as proof and bounds request size", () => {
    const material = structuredClone(inputs);
    const text = "Forensic investigations are ongoing.";
    material[0]!.text = Array.from({ length: 50 }, (_, i) =>
      "Visitors to the port can buy seasonal tickets through the main office near the central crossing at gate " + i + ".").join("\n") + "\n" + text;
    const draft = story();
    draft.body.happened[0]!.text = "The company said investigators were still examining the incident.";
    const checks = checksFor(draft, material);
    const selected = checks.find((c) => c.claim.includes("investigators"))!.evidence;
    assert.ok(selected.some((s) => s.includes(text)));
    assert.ok(selected.some((s) => s.includes("outlet2.example")));
    assert.ok(checks.every((c) => c.evidence.join("").length <= 2_500));
    material[0]!.source.access = "headline";
    assert.throws(() => checksFor(draft, material), reason("insufficient_evidence"));
  });

  it("rejects missing, duplicate, unauthorized, malformed and uncalibrated results", async () => {
    const draft = story();
    for (const text of ["{}", "null", "[]", "approved"]) {
      await assert.rejects(decide(async () => text, draft, inputs), reason("decision_format"));
    }
    for (const extra of ['"c1":"supported"', '"revised":"new headline"', '"c1":"hold"']) {
      await assert.rejects(decide(async (req) => "{" + extra + "," + verdict(cases(req)).slice(1), draft, inputs),
        reason("decision_format"));
    }
    for (const vote of ["supported", "hold"]) {
      await assert.rejects(decide(async (req) =>
        JSON.stringify(Object.fromEntries(Object.keys(cases(req)).map((id) => [id, vote]))), draft, inputs),
      reason("decision_control"));
    }
  });

  it("never silently removes a substantive claim or allows a rejected headline, location or change", async () => {
    const draft = story();
    for (const claim of [headline, "Halifax", "Passengers returned", "first passengers", "small boats"]) {
      await assert.rejects(decide(async (req) => verdict(cases(req), claim), draft, inputs), reason("insufficient_evidence"));
    }
    const accepted = await decide(async (req) => verdict(cases(req), "Workers will check"), draft, inputs);
    assert.equal(accepted.body.summary, undefined);
    assert.ok(draft.body.summary);
    assert.deepEqual(accepted.body.happened, draft.body.happened);
  });

  it("checks the last edited wording and never retries a real evidence hold", async () => {
    const rewritten = "Crews inspected the gate once more before sunrise. " + submission().next[0]!.text;
    let calls = 0;
    const write = reporter(async (request) => {
      ++calls;
      if (calls === 1) return JSON.stringify(submission());
      if (calls === 2) return JSON.stringify({ decision: "publish", headline, fixes: [{ paragraph: 4, text: rewritten, sources: [2] }] });
      assert.ok(decisionFormat(request));
      const items = cases(request);
      assert.ok(Object.values(items).some((c) => c.claim.includes("sunrise")));
      return verdict(items, "sunrise");
    });
    await assert.rejects(write(inputs, null, fresh), (e) => e instanceof Unpublished && e.category === "insufficient_evidence");
    assert.equal(calls, 3);
  });

  it("allows one spare request for an invalid response and never spends it on a quota denial", async () => {
    for (const failure of ["wrong", "always", "quota"]) {
      let calls = 0;
      const send: Complete = async (request) => {
        ++calls;
        if (calls === 1) return JSON.stringify(submission());
        if (calls === 2) return JSON.stringify({ decision: "publish", headline, fixes: [] });
        if (failure === "quota") throw new NewsError("upstream_busy", "Please try later", 90);
        if (failure === "always" || calls === 3) return "{}";
        return verdict(cases(request));
      };
      const write = reporter(send);
      const attempt = write(inputs, null, fresh);
      if (failure === "quota") await assert.rejects(attempt, (e) => e instanceof NewsError && e.code === "upstream_busy");
      else if (failure === "always") await assert.rejects(attempt, (e) => e instanceof Unpublished && e.category === "decision_format");
      else assert.ok(await attempt);
      assert.equal(calls, failure === "quota" ? 3 : 4);
    }
  });

  it("reuses completed edits only when a provider interrupted a final check of the same evidence", async () => {
    let calls = 0;
    const write = reporter(async (req) => {
      ++calls;
      if (calls === 1) return JSON.stringify(submission());
      if (calls === 2) return JSON.stringify({ decision: "publish", headline, fixes: [] });
      assert.ok(decisionFormat(req));
      if (calls === 3) throw new NewsError("upstream_busy", "Delayed", 60);
      return verdict(cases(req));
    });
    await assert.rejects(write(inputs, null, fresh), (e) => e instanceof NewsError && e.code === "upstream_busy");
    assert.ok(await write(inputs, null, fresh));
    assert.equal(calls, 4);
  });
});
