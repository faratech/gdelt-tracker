import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DAY, MINUTE } from "../src/shared/time.ts";
import { Editions } from "../src/server/desk/editions.ts";
import { ARTICLE_CALL_LIMIT, FreeQuota } from "../src/server/freeQuota.ts";
import { NewsError } from "../src/server/gdelt.ts";
import { at } from "./deskFixtures.ts";

const snapshot = (remaining: number, limit = 1000) => ({ data: { free_model_daily_requests: { remaining, limit } } });
const busy = (error: unknown) => error instanceof NewsError && error.code === "upstream_busy";

describe("using the free router throughout the day", () => {
  it("counts real calls in one sliding minute across retries, midnight and restarts", async (t) => {
    const log = new Editions(":memory:");
    t.after(() => log.close());
    let time = DAY - 20_000;
    const newQuota = () => {
      const quota = new FreeQuota(async () => snapshot(1000), () => time);
      quota.persist(log);
      return quota;
    };
    let quota = newQuota();
    await quota.refresh();
    for (let i = 0; i < 20 - ARTICLE_CALL_LIMIT; i++) quota.take();
    assert.equal(quota.wait("front", 30, 0), 0);
    assert.equal(quota.wait("front", 30, 1), MINUTE);
    quota.take();
    assert.equal(quota.wait("front", 30, 0), MINUTE);
    for (let i = 1; i < ARTICLE_CALL_LIMIT; i++) quota.take();
    assert.throws(() => quota.take(), busy);
    time += 30_000;
    quota = newQuota();
    await quota.refresh();
    assert.equal(quota.wait("front", 30, 0), 30_000);
    assert.throws(() => quota.take(), busy);
    time += 30_000;
    quota.take();
    assert.equal(log.callsSince(time).length, 1);
  });

  it("reconciles shared account use once a minute and leaves a last call available to a reader", async () => {
    let time = at, probes = 0;
    const quota = new FreeQuota(async () => snapshot(++probes === 1 ? 900 : 1), () => time);
    await Promise.all([quota.refresh(), quota.refresh(), quota.refresh()]);
    assert.equal(probes, 1);
    assert.equal(quota.wait("section", 30, 1), 0);
    time += MINUTE;
    await quota.refresh();
    assert.equal(probes, 2);
    assert.ok(quota.wait("front", 30, 0) > 0);
    quota.take();
    assert.throws(() => quota.take(), busy);
    time = Math.ceil(time / DAY) * DAY;
    quota.take();
    await quota.refresh();
    assert.equal(probes, 3);
  });

  it("deducts calls made while checking the account, and never resets a good counter on errors", async () => {
    let time = at, probes = 0;
    const pending = Promise.withResolvers<unknown>();
    const quota = new FreeQuota(async () => {
      probes++;
      if (probes === 1) return pending.promise;
      if (probes === 2) return snapshot(1001);
      throw new Error("Metadata unavailable");
    }, () => time);
    const check = quota.refresh();
    quota.take();
    pending.resolve(snapshot(1));
    await check;
    for (let i = 0; i < 2; i++) {
      time += MINUTE;
      await quota.refresh();
      assert.throws(() => quota.take(), busy);
    }
    assert.equal(probes, 3);
  });

  it("gives first editions and updates more headroom than section-only stories", async () => {
    let left = 490, time = DAY / 2;
    const quota = new FreeQuota(async () => snapshot(left), () => time);
    await quota.refresh();
    assert.ok(quota.wait("section", 30, 0) > 0);
    assert.equal(quota.wait("update", 30, 0), 0);
    assert.equal(quota.wait("front", 30, 0), 0);
    time += MINUTE;
    left = 435;
    await quota.refresh();
    assert.ok(quota.wait("update", 30, 0) > 0);
    assert.equal(quota.wait("front", 30, 0), 0);
    time = DAY - 5 * MINUTE;
    await quota.refresh();
    assert.equal(quota.wait("section", 30, 0), 0);
  });

  it("admits a first edition during turnover without spending the rest of the day’s allowance", async () => {
    let time = DAY / 3, left = 560;
    const quota = new FreeQuota(async () => snapshot(left), () => time);
    await quota.refresh();
    // The 24h target would defer all new stories when another app has
    // already used hundreds of requests. First editions can catch up.
    assert.equal(quota.wait("front", 30, 0, 7), 0);
    assert.ok(quota.wait("lead", 30, 0, 7) > 0);
    assert.ok(quota.wait("update", 30, 0, 7) > 0);
    assert.ok(quota.wait("section", 30, 0, 0) > 0);
    assert.equal(quota.wait("lead", 30, 0, 0), 0);
    time += MINUTE;
    left = 505;
    await quota.refresh();
    quota.take();
    assert.ok(quota.wait("front", 30, 0, 2) > 0);
    assert.ok(quota.wait("lead", 30, 0, 0) > 0);
    // With only a few hours left, never use a fixed front-page allowance
    // that could exhaust the last requests in a single burst.
    time = DAY - 2 * 60 * MINUTE;
    left = 56;
    await quota.refresh();
    quota.take();
    assert.ok(quota.wait("front", 30, 0) > 0);
    assert.ok(quota.wait("lead", 30, 0, 0) > 0);
  });

  it("allows a fresh front page to use unused half-hour capacity while pacing retries and actual calls", async () => {
    let now = DAY / 3;
    const quota = new FreeQuota(async () => snapshot(490), () => now);
    await quota.refresh();
    quota.take();
    assert.ok(quota.wait("front", 30, 0, 1) > 0);
    assert.equal(quota.wait("front", 30, 0, 1, true), 0);
    for (let i = 0; i < 12; i++) quota.take();
    assert.ok(quota.wait("front", 30, 0, 1, true) > 0);
    now += 31 * MINUTE;
    assert.equal(quota.wait("front", 30, 0, 1, true), 0);
    quota.take();
    now += 130_000;
    assert.equal(quota.wait("update", 30, 0, 0), 0);
    quota.take();
    quota.take();
    now += 130_000;
    assert.ok(quota.wait("update", 30, 0, 0) > 0);
    now += 130_000;
    assert.equal(quota.wait("update", 30, 0, 0), 0);
  });

  it("leaves room for a correction, a recheck and one possible retry per active story", async () => {
    const minute = new FreeQuota(async () => snapshot(1000), () => at);
    await minute.refresh();
    for (let i = 0; i < 13; i++) minute.take();
    assert.equal(minute.wait("front", 30, 0), 0);
    assert.equal(minute.wait("front", 30, 1), MINUTE);
    const end = new FreeQuota(async () => snapshot(2), () => DAY - 2 * MINUTE);
    await end.refresh();
    assert.equal(end.wait("front", 30, 0), 2 * MINUTE);
    end.take();
  });

  it("honors retry seconds, dates and reset times for readers and background work", () => {
    let time = at;
    const quota = new FreeQuota(async () => null, () => time);
    for (const headers of [
      new Headers({ "retry-after": "45" }),
      new Headers({ "retry-after": new Date(at + 45_000).toUTCString() }),
      new Headers({ "x-ratelimit-reset": String(at / 1000 + 45) }),
      new Headers({ "x-ratelimit-reset": String(at + 45_000) }),
    ]) {
      time = at;
      assert.equal(quota.pause(new Response(null, { status: 429, headers })), 46);
      assert.throws(() => quota.take(), busy);
      assert.equal(quota.wait("front", 30, 0), 46_000);
      time += 46_000;
      quota.take();
    }
  });

  it("carries the provider cooldown through service restarts", (t) => {
    const log = new Editions(":memory:");
    t.after(() => log.close());
    let time = at;
    const first = new FreeQuota(async () => null, () => time);
    first.persist(log);
    first.pause(new Response(null, { status: 429, headers: { "retry-after": "120" } }));
    time += MINUTE;
    const next = new FreeQuota(async () => null, () => time);
    next.persist(log);
    assert.throws(() => next.take(), busy);
    assert.equal(next.wait("front", 30, 0), 61_000);
    time += 61_000;
    next.take();
  });

  it("restores background throughput gradually while leaving room for an in-flight review", () => {
    let time = at;
    const quota = new FreeQuota(async () => null, () => time);
    quota.pause(new Response(null, { status: 429 }));
    time += MINUTE + 1000;
    assert.equal(quota.wait("front", 30, 0), 0);
    assert.equal(quota.wait("front", 30, 1), MINUTE);
    for (let i = 0; i < 8; i++) quota.take();
    assert.equal(quota.wait("front", 30, 0), MINUTE);
    quota.take();
    time += 10 * MINUTE;
    for (let i = 0; i < 8; i++) quota.take();
    assert.equal(quota.wait("front", 30, 0), 0);
  });

  it("keeps top stories moving when another application used much of the daily allowance", async () => {
    let time = DAY / 2;
    const quota = new FreeQuota(async () => snapshot(120), () => time);
    await quota.refresh();
    assert.equal(quota.wait("front", 30, 0), 0);
    assert.ok(quota.wait("section", 30, 0) > 0);
    assert.ok(quota.wait("front", 30, 1) > 0);
    quota.take();
    assert.ok(quota.wait("front", 30, 0) > 0);
    time += 20 * MINUTE;
    assert.equal(quota.wait("update", 30, 0, 0), 0);
    assert.ok(quota.wait("section", 30, 0) > 0);
  });

  it("paces automatic work conservatively when no valid metadata can be obtained", async () => {
    let time = DAY - 5 * MINUTE;
    const quota = new FreeQuota(async () => ({ data: { free_model_daily_requests: { limit: "1000", remaining: 1000 } } }), () => time);
    await quota.refresh();
    for (let i = 0; i < 49; i++) {
      quota.take();
      if ((i + 1) % 15 === 0) time += MINUTE;
    }
    assert.ok(quota.wait("front", 30, 0) > 0);
  });
});
