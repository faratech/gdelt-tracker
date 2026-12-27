/** Repeatable, offline benchmark. Nothing in ARCHIVE_DIR is ever opened. */
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Archive } from "../src/server/archive.ts";
import { Reader } from "../src/server/reader.ts";
import { setTimeout as delay } from "node:timers/promises";
import { RateLimiter } from "../src/server/rateLimit.ts";
import { QUARTER, Store, type Entry } from "../src/server/store.ts";
import { findCountry } from "../src/shared/countries.ts";
import { DAY, MINUTE } from "../src/shared/time.ts";
import { groupStories } from "../src/shared/stories.ts";

const count = Number(process.argv[2] ?? 3_000_000);
if (!Number.isSafeInteger(count) || count < 1000 || count > 5_000_000) throw new Error("Pass an article count from 1000 to 5000000.");
const now = Date.UTC(2026, 11, 15, 12, 10);
const countries = ["France", "India", "United Kingdom", "United States", "Germany", "Japan", "Brazil", "Canada", "Mexico", "Australia", "Kenya"];
const headlines = ["Rising interest rates reshape housing market", "Farmers prepare for the rainy season", "Flood warnings issued as storm approaches", "Parliament debates regional tax reform", "Football team reaches national final", "Coastal cities invest in clean energy", "Trade talks resume after summer break"];
function report(i: number): Entry {
  const domain = `press${i % 5500}.example`;
  const country = countries[i % countries.length]!;
  return {
    domain, url: `https://${domain}/world/articles/${i}`,
    title: `${i % 5011 ? headlines[i % headlines.length] : "Glacier expedition returns"} in ${country} • report ${i}`,
    image: i % 3 ? null : `https://${domain}/photos/${i}.jpg`,
    summary: `Local officials in district ${i % 300} reported changes on day ${i % 28 + 1}. More details are expected from the regional office in ${country} later this week.`,
    country, language: i % 5 ? "English" : "French",
  };
}

function time(name: string, work: () => number): void {
  const total = work();
  const elapsed = Array.from({ length: 20 }, () => {
    const start = performance.now();
    if (work() !== total) throw new Error(`${name} was not repeatable`);
    return performance.now() - start;
  }).sort((a, b) => a - b);
  console.log(`${name} (${total}) p50 ${elapsed[9]!.toFixed(2)} ms, p95 ${elapsed[18]!.toFixed(2)} ms`);
}

/** Capture request latency and the delay experienced by unrelated HTTP
 * work while serving separate requests. Invalidate by advancing progress. */
async function responsiveness(name: string, run: (i: number) => Promise<number>): Promise<void> {
  const expected = await run(0);
  const timings: number[] = [];
  let last = performance.now();
  let gap = 0;
  const heartbeat = setInterval(() => {
    const next = performance.now();
    gap = Math.max(gap, next - last);
    last = next;
  }, 2);
  try {
    for (let i = 1; i <= 20; i++) {
      const start = performance.now();
      if (await run(i) !== expected) throw new Error(`${name} was not repeatable`);
      timings.push(performance.now() - start);
      await delay(4);
    }
  } finally {
    clearInterval(heartbeat);
  }
  timings.sort((a, b) => a - b);
  console.log(`${name} (${expected}) p50 ${timings[9]!.toFixed(3)} ms, p95 ${timings[18]!.toFixed(3)} ms, longest timer gap ${gap.toFixed(1)} ms`);
}

const folder = mkdtempSync(join(tmpdir(), "gdelt-benchmark-"));
const file = join(folder, "news.db");
try {
  console.log(`${process.version} • ${count.toLocaleString()} synthetic reports`);
  const start = performance.now();
  const db = new Store(file);
  try {
    const buckets = (7 * DAY) / QUARTER;
    for (let i = 0; i < buckets; i++) {
      const from = Math.floor(i * count / buckets);
      const end = Math.floor((i + 1) * count / buckets);
      db.add(Math.floor(now / QUARTER) * QUARTER - i * QUARTER + MINUTE, Array.from({ length: end - from }, (_, j) => report(from + j)));
    }
  } finally {
    db.close();
  }
  console.log(`Indexed in ${((performance.now() - start) / 1000).toFixed(1)} s, ${(statSync(file).size / 2 ** 20).toFixed(1)} MiB on disk`);
  const reader = new Store(file);
  try {
    const archive = new Archive(reader, () => now);
    archive.update({ updatedAt: now, coveredFrom: now - 7 * DAY, added: true });
    const search = (q: string, country?: string) => archive.search({ q, country: findCountry(country) ?? null, timespan: "7d" })!.articles;
    time("Broad query", () => search("storm").length);
    time("Rare phrase", () => search('"glacier expedition"').length);
    time("Country filter", () => search("tax reform", "France").length);
    time("No matches", () => search("sunflower").length);
    const articles = search("energy");
    time("Group stories", () => groupStories(articles).length);
    const bySite = performance.now();
    const matches = archive.search({ q: "storm", country: null, timespan: "7d", domain: "press12.example" });
    console.log(`Single publisher (${matches?.articles.length}) ${(performance.now() - bySite).toFixed(1)} ms`);
    time("Publisher repeats", () => archive.search({ q: "storm", country: null, timespan: "7d", domain: "press12.example" })!.articles.length);
    time("Historical language", () => archive.search({
      q: "housing", country: null, timespan: "7d", range: { from: "2026-12-11", to: "2026-12-11" }, language: "French",
    })!.articles.length);
    const worker = new Reader(file, () => { throw new Error("Unusable benchmark fixture"); });
    const query = { q: "storm", country: null, timespan: "7d" } as const;
    const read = async (i: number) => (await worker.find(query, { updatedAt: now + i, added: false, coveredFrom: now - 7 * DAY }, now))!.articles.length;
    try {
      await responsiveness("Inline", async () => archive.search(query)!.articles.length);
      await responsiveness("Worker, cache miss", read);
      await responsiveness("Worker, cache hit", () => read(20));
    } finally {
      worker.close();
    }
  } finally {
    reader.close();
  }
  time("11,000 distinct clients", () => {
    const limiter = new RateLimiter(20, MINUTE, () => now);
    let passed = 0;
    for (let i = 0; i < 11_000; i++) if (!limiter.hit(String(i))) passed++;
    return passed;
  });
  console.log(`Peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}
