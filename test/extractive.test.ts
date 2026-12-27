import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { describe, it } from "node:test";
import { configuredBriefing } from "../src/server/briefing.ts";
import { extract, passages } from "../src/server/extractive.ts";
import { idOf } from "../src/shared/links.ts";
import type { Article } from "../src/shared/types.ts";

const article = (domain: string, title: string, summary = ""): Article => ({
  title, domain, summary, url: `https://${domain}/story`, seenAt: null, image: null, language: "English", country: "", relevance: 1,
});

const matrix = (n: number) => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j): number => i === j ? 1 : 0.6));

describe("source-preserving summaries", () => {
  it("keeps place names and abbreviations together, and drops unfinished excerpts", () => {
    const title = "A new ferry service from Florida";
    const complete = "The ferry departs from St. Petersburg on Wednesday.";
    const source = article("press.test", title, complete + " The company said it would…");
    assert.deepEqual(passages([source]).map((p) => p.text), [title, complete]);
    const other = "The U.S. Embassy in Paris will open on Friday.";
    assert.equal(passages([article("daily.test", title, other)])[1]?.text, other);
    assert.throws(() => extract(passages([article("wire.test", "Officials announced…")]), [source], [[1]]));
  });

  it("omits publisher prompts, photo captions, relative update labels and teaser questions", () => {
    const title = "The bridge will open tomorrow";
    for (const summary of [
      "Follow along as we bring you live updates on the opening.",
      "The official source of news, photos and videos of the new bridge.",
      "Bridge news: The development was reported about 8 minutes ago.",
      "A person walks along a riverside path in Rome on July 1, 2026.",
      "Got a gift card for Christmas?",
    ]) {
      assert.deepEqual(passages([article("press.test", title, summary)]).map((p) => p.text), [title]);
    }
  });

  it("keeps adjacent relevant sentences verbatim and never joins across an omission", () => {
    const first = "Ferry operators have suspended crossings.";
    const last = "The port will reopen on Tuesday.";
    const result = (between: string) => {
      const a = article("press.test", "Ferry service suspended", first + between + last);
      const candidates = passages([a]);
      return extract(candidates, [a], matrix(candidates.length)).points[0]?.text;
    };
    assert.equal(result(" "), first + " " + last);
    assert.equal(result(" Subscribe for local announcements. "), first);
  });

  it("offers a related detail in place of an almost identical headline", () => {
    const lead = article("press.test", "Rescuers evacuate nearby villages");
    const other = article("daily.test", "Rescuers evacuate nearby villages amid flood", "Volunteers coordinated the evacuation by boat.");
    const similarity = [[1, 0.97, 0.4], [0.97, 1, 0.42], [0.4, 0.42, 1]];
    const { points } = extract(passages([lead, other]), [lead, other], similarity);
    assert.deepEqual(points, [{ text: other.summary, kind: "excerpt", sources: [idOf(other.url)] }]);
  });

  it("uses real passages, omits close paraphrases and rejects malformed model output", () => {
    const a = article("press.test", "Bridge opens to traffic", "The bridge opened to traffic on Monday.");
    const b = article("daily.test", "New crossing welcomes cars");
    const c = article("other.test", "Tolls will be waived until January");
    const candidates = passages([a, b, c]);
    const scores = matrix(4);
    scores[1]![2] = scores[2]![1] = 0.97;
    assert.deepEqual(extract(candidates, [a, b, c], scores).points, [
      { text: a.summary, kind: "excerpt", sources: [idOf(a.url)] },
      { text: c.title, kind: "headline", sources: [idOf(c.url)] },
    ]);
    for (const malformed of [undefined, [], [1], { scores }, scores.slice(1), [null, ...scores.slice(1)], [[1, 0, 1, "0"], ...scores.slice(1)]]) {
      assert.throws(() => extract(candidates, [a, b, c], malformed));
    }
  });

  it("queues short local bursts, shares waiting work and recovers a slot after a failure", async (t) => {
    let calls = 0, peak = 0, active = 0;
    const server = createServer(async (req, res) => {
      const first = ++calls === 1;
      peak = Math.max(peak, ++active);
      req.resume();
      await new Promise((resolve) => setTimeout(resolve, 15));
      active--;
      if (first) res.writeHead(503).end();
      else res.end(JSON.stringify({ scores: [[1]] }));
    });
    t.after(() => { server.close(); });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const service = configuredBriefing({
      SUMMARY_URL: `http://127.0.0.1:${address.port}`, SUMMARY_MODE: "extractive", SUMMARY_MODEL: "test",
    })!;
    const run = (index: number) => {
      const a = article(`outlet-${index}.test`, `Public works programme number ${index}`);
      return service.summarize([idOf(a.url)], [a]);
    };
    const burst = Array.from({ length: 12 }, (_, i) => run(i));
    const repeated = run(11);
    const overflow = run(12);
    const settled = await Promise.allSettled([...burst, repeated, overflow]);
    assert.equal(settled.filter((s) => s.status === "fulfilled").length, 12);
    assert.equal(settled.at(-1)?.status, "rejected");
    await assert.rejects(overflow, /busy/);
    assert.deepEqual(await repeated, await burst[11]);
    assert.equal(calls, 12);
    assert.equal(peak, 2);
    assert.equal((await run(12)).points.length, 1);
  });

  it("deduplicates in-flight inference, rechecks access and invalidates corrected articles", async (t) => {
    const a = article("press.test", "Ferry service", "Ferries will resume on Monday.");
    let calls = 0, charged = 0;
    const server = createServer(async (req, res) => {
      calls++;
      let body = "";
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      assert.equal(req.headers.authorization, "Bearer private-credential");
      assert.equal(request.model, "test");
      assert.doesNotMatch(body, /https:|press\.test|private-credential/);
      assert.equal(request.input.length, 2);
      res.end(JSON.stringify({ scores: matrix(2) }));
    });
    t.after(() => { server.close(); });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const service = configuredBriefing({
      SUMMARY_URL: `http://127.0.0.1:${address.port}/similarity`, SUMMARY_MODEL: "test",
      SUMMARY_MODE: "extractive", SUMMARY_API_KEY: "private-credential",
    })!;
    const run = (reports: Article[]) => service.summarize([idOf(a.url)], reports, () => { charged++; });
    const pair = await Promise.all([run([a]), run([a])]);
    assert.deepEqual(pair[0], pair[1]);
    assert.deepEqual(await run([a]), pair[0]);
    await assert.rejects(run([]), /no longer available/);
    assert.equal(calls, 1);
    assert.equal(charged, 1);
    const edit = { ...a, summary: "Ferries will resume on Tuesday." };
    assert.equal((await run([edit])).points[0]?.text, edit.summary);
    assert.equal(calls, 2);
    assert.equal(charged, 2);
  });
});
