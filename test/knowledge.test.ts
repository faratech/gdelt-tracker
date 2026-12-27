import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { crc32, deflateRawSync, gunzipSync } from "node:zlib";
import { downloads, MAX_FILE } from "../src/server/gdeltFiles.ts";
import { announcedKnowledge, KnowledgeFeed, readKnowledge, topicMask, type Knowledge } from "../src/server/knowledge.ts";
import { QUARTER } from "../src/server/store.ts";
import { idOf } from "../src/shared/links.ts";
import { sectionBit } from "../src/shared/sections.ts";
import { HOUR, MINUTE } from "../src/shared/time.ts";

const at = Date.parse("2026-09-15T04:45:00Z");
const stamp = (time: number) => new Date(time).toISOString().replace(/\D/gu, "").slice(0, 14);
const url = "https://paper.test/2026/09/article";
const line = (time: number, tags: string, address = url, collection = "1") =>
  ["ID", stamp(time), collection, "paper.test", address, "", "", tags, "private fields are ignored"].join("\t");

/** The local ZIP header and deflated member used by the GKG reader. */
function zip(at: number, raw: string) {
  const member = Buffer.from(stamp(at) + ".gkg.csv");
  const header = Buffer.alloc(30);
  const text = Buffer.from(raw);
  const body = deflateRawSync(text);
  header.writeUInt32LE(0x04034b50);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(crc32(text), 14);
  header.writeUInt32LE(body.length, 18);
  header.writeUInt32LE(text.length, 22);
  header.writeUInt16LE(member.length, 26);
  return Buffer.concat([header, member, body]);
}

describe("GDELT Global Knowledge Graph topic votes", () => {
  it("matches only web documents for this timestamp, combines repeated URLs and ignores broad themes", () => {
    const other = "https://paper.test/another";
    const file = zip(at, [
      line(at, "WB_635_PUBLIC_HEALTH;"), line(at, "SCIENCE;WB_635_PUBLIC_HEALTH;"),
      line(at, "GENERAL_HEALTH;MEDIA_SOCIAL;LEADER;", other),
      line(at, "ARMEDCONFLICT;", url, "2"), line(at + QUARTER, "ELECTION;"),
      line(at, "TERROR;", "file:///invalid"), "broken",
    ].join("\n"));
    assert.deepEqual(readKnowledge(file, at), { at, places: [], entries: [
      [idOf(url), sectionBit("health") | sectionBit("science")], [idOf(other), 0],
    ] });
    assert.equal(topicMask("ECON_INFLATION;CYBER_ATTACK;TAX_FNCACT_ATHLETE;TAX_FNCACT_FILMMAKER;"),
      sectionBit("business") | sectionBit("technology") | sectionBit("sport") | sectionBit("culture"));
  });

  it("retains bounded geographic names per web article without treating country mentions as events", () => {
    const places = "4#Tel Aviv, Tel Aviv, Israel#IS#IS05#32#34#-781545;3#Tempe, Arizona, United States#US#USAZ#33#-111#12233;1#Israel#IS#IS;4#<script>#IS;4#Bogus#XX";
    const fields = line(at, "SCIENCE;").split("\t");
    fields[9] = places;
    fields[10] = "This extra field is not stored";
    const batch = readKnowledge(zip(at, fields.join("\t")), at);
    assert.deepEqual(batch.places, [[idOf(url), [["Tel Aviv", "IS"], ["Tempe", "US", "Arizona"]]]]);
  });

  it("rejects truncated, oversized, misnamed, corrupt and unsupported inputs", () => {
    const file = zip(at, line(at, "SCIENCE;"));
    assert.throws(() => readKnowledge(file.subarray(0, -1), at));
    assert.throws(() => readKnowledge(file, at - QUARTER));
    for (const [offset, value] of [[0, 0], [6, 1], [8, 0], [14, 0], [22, 0x7fffffff]] as const) {
      const broken = Buffer.from(file);
      broken.writeUInt32LE(value, offset);
      assert.throws(() => readKnowledge(broken, at));
    }
  });

  it("reuses a compact cache across restarts, follows GKG interval ends and drops expired votes", async () => {
    const notes = new Map<string, Uint8Array>();
    const store = {
      note: (key: string) => notes.get(key) ?? null,
      setNote: (key: string, bytes: Uint8Array) => { notes.set(key, bytes); },
    };
    const updates: Knowledge[] = [];
    const send = (data: Knowledge) => updates.push(data);
    const next = at + QUARTER;
    const file = stamp(next) + ".gkg.csv.zip";
    let downloads = 0;
    const get = async (address: string) => {
      assert.ok(address.startsWith("https://data.gdeltproject.org/gdeltv2/"));
      if (!address.endsWith(file)) return null;
      downloads++;
      return zip(next, line(next, "CYBER_ATTACK;"));
    };
    const one = new KnowledgeFeed(store, send, get);
    await one.update(at + 3 * MINUTE);
    assert.equal(updates.length, 0);
    await one.update(at + 4 * MINUTE, next);
    assert.equal(updates.at(-1)?.latest, next);
    assert.equal(updates.at(-1)?.topics.get(idOf(url)), sectionBit("technology"));
    assert.equal(notes.size, 1);
    assert.doesNotMatch(gunzipSync([...notes.values()][0]!).toString(), /paper\.test|private|CYBER_ATTACK/u);
    const two = new KnowledgeFeed(store, send, get);
    await two.update(next);
    assert.equal(downloads, 1);
    assert.equal(updates.at(-1)?.batches, 1);
    await two.update(next + 14 * HOUR);
    assert.equal(updates.at(-1)?.topics.size, 0);
    assert.equal(updates.at(-1)?.latest, 0);
  });

  it("works with a partial feed and retries a bad latest file after a cooldown", async () => {
    const send: Knowledge[] = [];
    let attempts = 0;
    const feed = new KnowledgeFeed({ note: () => null, setNote: () => {} }, (result) => send.push(result), async (address) => {
      if (address.includes(stamp(at - QUARTER))) return zip(at - QUARTER, line(at - QUARTER, "ELECTION;"));
      if (address.includes(stamp(at))) return ++attempts === 1 ? Buffer.from("oops") : zip(at, line(at, "ARMEDCONFLICT;"));
      return null;
    });
    await Promise.all([feed.update(at), feed.update(at)]);
    assert.equal(send.at(-1)?.latest, at - QUARTER);
    await feed.update(at + MINUTE);
    assert.equal(attempts, 1);
    await feed.update(at + QUARTER);
    assert.equal(attempts, 2);
    assert.equal(send.at(-1)?.topics.get(idOf(url)), sectionBit("world") | sectionBit("politics"));
  });
});

describe("release information and shared GDELT downloads", () => {
  it("only accepts recent interval ends from the GKG manifest", async () => {
    const release = (text: string) => announcedKnowledge(at + 4 * MINUTE, async (url, options) => {
      assert.equal(url, "https://data.gdeltproject.org/gdeltv2/lastupdate.txt");
      assert.equal(options?.redirect, "error");
      return new Response(text);
    });
    const line = (time: number) => `100 ${"a".repeat(32)} http://data.gdeltproject.org/gdeltv2/${stamp(time)}.gkg.csv.zip`;
    assert.equal(await release("other data\n" + line(at + QUARTER) + "\r\n"), at + QUARTER);
    assert.equal(await release(line(at)), at);
    for (const item of [line(at + 2 * QUARTER), line(at - HOUR), line(at + MINUTE), line(at).replace("data.gdeltproject.org", "wrong.test"),
      line(at).replace(".gkg.csv.zip", ".export.CSV.zip"), "x".repeat(2048) + "\n" + line(at)]) {
      assert.equal(await release(item), null);
    }
  });

  it("respects cached 404s for a bounded time, retries other misses and rejects oversized files", async () => {
    let now = at, calls = 0;
    const file = downloads(async (url, options) => {
      assert.equal(options?.redirect, "error");
      calls++;
      if (url === "too big") return new Response("test", { headers: { "Content-Length": String(MAX_FILE + 1) } });
      if (url === "missing") return new Response("missing", { status: 404 });
      if (now >= at + 30_000) return new Response("data");
      return new Response("missing", { status: 404, headers: { Age: "3570", "Cache-Control": "public, max-age=3600" } });
    }, () => now);
    assert.equal(await file("test"), null);
    now += 29_000;
    assert.equal(await file("test"), null);
    assert.equal(calls, 1);
    now += 1_000;
    assert.equal((await file("test"))?.toString(), "data");
    await file("missing");
    await file("missing");
    assert.equal(calls, 4);
    await assert.rejects(file("too big"));
  });
});
