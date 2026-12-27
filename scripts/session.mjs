/** Exercise a single tab under clock-accelerated polling and repeated searches.
 * The fixture server serves the real assets. All news and translations below
 * are synthetic so this never consumes a GDELT request or downloads a model. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";

const iterations = Number(process.argv[2] ?? 120);
const size = Number(process.argv[3] ?? 1000);
if (!Number.isInteger(iterations) || iterations < 40 || iterations > 1000 ||
    !Number.isInteger(size) || size < 100 || size > 2000) throw new Error("Choose 40–1000 searches with 100–2000 reports per search.");
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "dist/server.js"], {
  env: { PATH: process.env.PATH, PORT: "0", HOST: "127.0.0.1", GDELT_FIXTURE: "1", PHOTOS: "0", TRANSLATE: "0" },
  stdio: ["ignore", "pipe", "inherit"],
});
const exited = once(server, "exit");
let browser;
try {
  const [line] = await Promise.race([once(server.stdout, "data"), exited]);
  const base = /http:\S+/.exec(String(line))?.[0];
  assert.ok(base, "sample server started");
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const cdp = await page.context().newCDPSession(page);
  await page.clock.install();
  const reports = (q, at, next) => Array.from({ length: size }, (_, index) => {
    const n = next ? index : index + 1;
    const domain = `source-${n % 500}.example`;
    return {
      url: `https://${domain}/${q}/${n}`, domain, image: null, seenAt: at - n * 1000,
      country: ["France", "United Kingdom", "Spain", "Canada"][n % 4], language: n % 2 ? "English" : "French",
      title: `Report ${q} from city${n} about district${n} subject${n}`, summary: "", relevance: 1,
    };
  });
  let simulated = Date.now();
  let polls = 0;
  await page.route("**/api/news?*", (r) => {
    const params = new URL(r.request().url()).searchParams;
    const q = params.get("q");
    const live = params.get("quick") === "1";
    if (live) polls++;
    return r.fulfill({ json: {
      query: { q, timespan: "24h", country: null }, sample: false, stale: false, pending: false,
      coveredFrom: null, capped: false, translates: true, fetchedAt: simulated, articles: reports(q, simulated, live),
    } });
  });
  await page.route("**/api/translations?*", (r) => {
    const q = new URL(r.request().url()).searchParams.get("q");
    const translated = reports(q, simulated, true).filter((a) => a.language === "French").map((a) => ({ url: a.url, text: "Translated " + a.title }));
    return r.fulfill({ body: JSON.stringify(translated) + "\n" });
  });
  await page.route((url) => url.protocol.startsWith("http") && url.origin !== base, (r) => r.abort());
  await page.goto(base + "/?q=initial");
  await page.locator(".story-link").first().waitFor();
  const samples = [];
  const timings = [];
  const start = performance.now();
  for (let i = 1; i <= iterations; i++) {
    const before = performance.now();
    const q = `iteration${i}`;
    await page.evaluate((term) => {
      document.getElementById("q").value = term;
      document.getElementById("search").requestSubmit();
    }, q);
    await page.waitForFunction((term) => document.getElementById("title").textContent === term &&
      [...document.querySelectorAll(".story-link")].some((link) => link.textContent.startsWith("Translated ") && link.textContent.includes(term)), q);
    timings.push(performance.now() - before);
    simulated += 121_000;
    await page.clock.fastForward(121_000);
    await page.locator("#new-articles").waitFor();
    await page.evaluate(() => document.getElementById("new-articles").click());
    await page.waitForFunction(() => document.querySelector(".story-link")?.textContent.startsWith("Translated "));
    if (i % 10 === 0) {
      await page.evaluate(() => document.querySelector(".story-link").click());
      await page.locator("#story-title").waitFor();
      await page.evaluate(() => document.getElementById("story-analysis").click());
      await page.keyboard.press("Escape");
      await page.evaluate(() => document.getElementById("back").click());
      await page.locator(".story-link").first().waitFor();
    }
    if (i % 20 === 0 || i === iterations) {
      await cdp.send("HeapProfiler.collectGarbage");
      const { usedSize } = await cdp.send("Runtime.getHeapUsage");
      const { nodes, jsEventListeners } = await cdp.send("Memory.getDOMCounters");
      const heap = usedSize / 2 ** 20;
      samples.push({ heap, nodes, jsEventListeners });
      console.log(`${i} searches · ${polls} polls · heap ${heap.toFixed(2)} MiB · ${nodes} DOM nodes · ${jsEventListeners} listeners`);
    }
  }
  assert.deepEqual(errors, []);
  const delta = samples.at(-1).heap - samples[0].heap;
  timings.sort((a, b) => a - b);
  console.log(`${((performance.now() - start) / 1000).toFixed(1)} s · ${size} reports/search · p50 ${timings[Math.floor(iterations * .5)].toFixed(0)} ms · p95 ${timings[Math.floor(iterations * .95)].toFixed(0)} ms · heap change after warm-up ${delta.toFixed(2)} MiB`);
  assert.ok(polls >= iterations, "each search had a live update");
  assert.ok(delta < 10, "more than 10 MiB of retained data since warm-up");
  assert.ok(samples.at(-1).jsEventListeners < samples[0].jsEventListeners + 100, "event listeners accumulated");
} finally {
  await browser?.close();
  server.kill();
  await exited;
}
