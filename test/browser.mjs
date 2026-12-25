// Drives the built app in Chromium on sample data. Needs Playwright, which is
// preinstalled in Claude Code cloud sessions: npm run test:browser
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("Playwright is not installed. Run: npm install --no-save playwright && npx playwright install chromium");
  process.exit(1);
}

const server = spawn(process.execPath, ["dist/server.js"], {
  env: { ...process.env, PORT: "0", HOST: "127.0.0.1", GDELT_FIXTURE: "1", GDELT_RATE_LIMIT: "1000" },
  stdio: ["ignore", "pipe", "inherit"],
});
const [line] = await once(server.stdout, "data");
const base = /http:\S+/.exec(String(line))[0];
const browser = await chromium.launch();
let failed = 0;

async function check(name, options, run) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  // Publishers' images are not under test.
  await context.route((url) => url.origin !== base, (route) => route.abort());
  // Real translations need a download; the check that needs some supplies them.
  await context.route("**/api/translations*", (route) => route.fulfill({ body: "" }));
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push(m.text());
  });
  try {
    await run(page);
    assert.deepEqual(problems, [], "no errors in the console");
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.message.split("\n").slice(0, 6).join("\n     ")}`);
  } finally {
    await context.close();
  }
}

const rows = (page) => page.locator(".story");
const open = async (page, path = "/?q=earthquake&timespan=7d") => {
  await page.goto(base + path);
  await rows(page).first().waitFor();
};
const search = async (page, text) => {
  await page.fill("#q", text);
  await page.press("#q", "Enter");
};
// The status line counts articles; the heading counts stories.
const total = async (page) => Number(/(\d+) articles?, updated/.exec(await page.locator("#status").textContent())[1]);
const stories = async (page) => Number(/^\d+/.exec(await page.locator("#summary").textContent())[0]);
const showAll = async (page) => {
  const count = await stories(page);
  const end = Date.now() + 10_000;
  for (let drawn = 0; drawn < count; drawn = await rows(page).count()) {
    assert.ok(Date.now() < end, `only ${drawn} of ${count} stories were drawn`);
    await page.locator("#feed").evaluate((list) => (list.scrollTop = list.scrollHeight));
    await page.waitForTimeout(30);
  }
};
const pickCountry = async (page) => {
  const value = await page.locator("#country option").nth(1).getAttribute("value");
  await page.selectOption("#country", value);
  return value;
};

await Promise.all([
  check("loads, draws the map and labels sample data", {}, async (page) => {
    await open(page);
    assert.ok((await page.locator("path.dot").count()) > 5);
    await page.locator("path.land").waitFor();
    assert.match(await page.locator("#status").textContent(), /Recorded articles/);
    assert.equal(await rows(page).count(), 40);
    await showAll(page);
    assert.equal(await rows(page).count(), await stories(page));
    assert.ok((await stories(page)) < (await total(page)));
  }),

  check("a country can be chosen, shared, reloaded and cleared", {}, async (page) => {
    await open(page);
    const all = await total(page);
    const country = await pickCountry(page);
    assert.ok((await total(page)) < all);
    assert.equal(await page.locator("path.dot.is-selected").count(), 1);
    assert.equal(new URL(page.url()).searchParams.get("country"), country);
    await page.reload();
    await page.locator(".chip", { hasText: country }).click();
    assert.equal(await total(page), all);
    assert.equal(new URL(page.url()).searchParams.get("country"), null);
  }),

  check("clicking a circle filters the list", {}, async (page) => {
    await open(page);
    const all = await total(page);
    await page.locator("path.dot").last().dispatchEvent("click");
    assert.ok((await total(page)) < all);
  }),

  check("the time strip filters by dragging and by keyboard", {}, async (page) => {
    await open(page);
    const all = await total(page);
    const box = await page.locator(".plot").boundingBox();
    await page.mouse.move(box.x + box.width * 0.5, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, box.y + 20, { steps: 4 });
    assert.ok(await page.locator(".strip-tip").isVisible());
    await page.mouse.up();
    assert.equal(await page.locator(".chip").count(), 1);
    await page.locator(".chip").click();
    assert.equal(await total(page), all);
    await page.locator("#timeline input").first().focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator(".chip").count(), 1);
    assert.equal(await page.locator("#timeline input").first().inputValue(), "1");
  }),

  check("every map style draws, and respects the country filter", {}, async (page) => {
    await open(page);
    await page.check('#mode input[value="groups"]', { force: true });
    assert.ok((await page.locator(".count").count()) > 3);
    const country = await pickCountry(page);
    assert.ok((await total(page)) > 0, country);
    await page.check('#mode input[value="heat"]', { force: true });
    await page.locator("canvas").waitFor();
    assert.equal(await page.locator(".count").count(), 0);
    await page.check('#mode input[value="circles"]', { force: true });
    assert.equal(await page.locator("canvas").count(), 0);
  }),

  check("clicking a group zooms in and splits it", {}, async (page) => {
    await open(page);
    await page.check('#mode input[value="groups"]', { force: true });
    const group = page.locator(".leaflet-marker-icon.is-group").first();
    assert.match(await group.getAttribute("aria-label"), /^\d+ countries, \d+ articles$/);
    const label = await group.getAttribute("aria-label");
    await group.dispatchEvent("click");
    await page.waitForFunction((l) => !document.querySelector(`[aria-label="${l}"]`), label);
    await page.locator(".count").first().waitFor();
  }),

  check("sorting reorders the list", {}, async (page) => {
    await open(page);
    await page.selectOption("#sort", "country");
    const names = await page.locator(".story > .meta .place").allTextContents();
    assert.deepEqual(names, names.toSorted((a, b) => a.localeCompare(b)));
  }),

  check("sharing copies the link, and Esc closes the dialog", {}, async (page) => {
    await open(page);
    await page.click("#share");
    assert.equal(await page.locator("#share-links a").count(), 4);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#share-dialog").isVisible(), false);
    await page.click("#share");
    await page.click("#copy");
    await page.locator("#toast.is-shown").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), page.url());
  }),

  check("headlines are translated in place, and can be switched back", {}, async (page) => {
    let articles;
    await page.route("**/api/translations*", async (route) => {
      const url = route.request().url().replace("translations", "news");
      ({ articles } = await (await page.request.get(url)).json());
      const lines = articles.filter((a) => a.language !== "English").map((a) => ({ url: a.url, title: `EN <b>${a.title}` }));
      await route.fulfill({ body: `${JSON.stringify(lines.slice(0, 9))}\n${JSON.stringify(lines.slice(9))}\n` });
    });
    await open(page);
    const english = page.locator(".headline", { hasText: /^EN <b>/ });
    await english.first().waitFor();
    await showAll(page);
    const foreign = await page.locator(".story .swap").count();
    assert.ok(foreign > 10);
    assert.equal(await english.count(), foreign);
    await page.locator(".swap").filter({ visible: true }).first().click();
    assert.equal(await english.count(), foreign - 1);
    await page.click("#share");
    const [file] = await Promise.all([page.waitForEvent("download"), page.click("#export-json")]);
    assert.ok(JSON.parse(await readFile(await file.path(), "utf8")).every((a) => a.titleEnglish));
    await page.keyboard.press("Escape");
    await page.uncheck("#english");
    assert.equal(await english.count(), 0);
    await page.reload();
    await rows(page).first().waitFor();
    assert.equal(await page.locator("#english").isChecked(), false);
    assert.equal(await english.count(), 0);
  }),

  check("exports exactly the articles shown", {}, async (page) => {
    await open(page);
    await pickCountry(page);
    const shown = await total(page);
    for (const [button, count] of [
      ["#export-json", (text) => JSON.parse(text).length],
      ["#export-csv", (text) => text.trim().split("\r\n").length - 1],
    ]) {
      await page.click("#share");
      const [file] = await Promise.all([page.waitForEvent("download"), page.click(button)]);
      assert.equal(count(await readFile(await file.path(), "utf8")), shown, button);
    }
  }),

  check("empty, rejected and failed searches explain themselves", {}, async (page) => {
    await open(page);
    await search(page, "nothing");
    await page.getByText("Nothing about nothing in the sample data").waitFor();
    assert.equal(await page.locator("path.dot").count(), 0);
    assert.equal(await rows(page).count(), 0);
    await search(page, "xy");
    await page.getByText("That search did not work").waitFor();
    await search(page, "fail");
    await page.getByText("GDELT did not answer").waitFor();
    await page.getByRole("button", { name: "Try again" }).waitFor();
    await search(page, "earthquake");
    await rows(page).first().waitFor();
    await search(page, "   ");
    assert.equal(await page.locator("#q").evaluate((q) => q.validity.valid), false);
  }),

  check("a busy GDELT is retried without being asked", {}, async (page) => {
    let calls = 0;
    await page.route("**/api/news*", (route) =>
      ++calls === 1
        ? route.fulfill({ status: 503, json: { error: { code: "upstream_busy", message: "Busy", retryAfter: 1 } } })
        : route.continue(),
    );
    await page.goto(`${base}/?q=earthquake&timespan=7d`);
    await page.getByText("This page will try again").waitFor();
    await rows(page).first().waitFor();
    assert.equal(calls, 2);
  }),

  check("quick results show first, and GDELT's are added without losing the place", {}, async (page) => {
    let release;
    let busy = true;
    const answer = new Promise((resolve) => (release = resolve));
    await page.route("**/api/news*", async (route) => {
      const wait = new URL(route.request().url()).searchParams.get("wait") === "1";
      const json = await (await route.fetch()).json();
      if (!wait) return route.fulfill({ json: { ...json, pending: true, articles: json.articles.slice(0, 40) } });
      if (busy) {
        busy = false;
        return route.fulfill({ status: 503, json: { error: { code: "upstream_busy", message: "Busy", retryAfter: 1 } } });
      }
      await answer;
      return route.fulfill({ json });
    });
    await open(page);
    assert.equal(await total(page), 40);
    await page.getByText("this page will try it again").waitFor();
    await page.getByText("Checking GDELT for more").waitFor();
    const country = await pickCountry(page);
    await page.locator("#feed").evaluate((list) => (list.scrollTop = 60));
    const before = await total(page);
    release();
    await page.waitForFunction(() => document.querySelector("#progress").hidden);
    assert.ok((await total(page)) > before);
    assert.equal(await page.locator("#country").inputValue(), country);
    assert.equal(await page.locator("#feed").evaluate((list) => list.scrollTop), 60);
  }),

  check("a newer search wins over a slower earlier one", {}, async (page) => {
    await open(page);
    await page.route("**/api/news?q=slow*", async (route) => {
      await new Promise((r) => setTimeout(r, 700));
      await route.continue().catch(() => undefined);
    });
    await search(page, "slow");
    await search(page, "nothing");
    await page.getByText("Nothing about nothing").waitFor();
    await page.waitForTimeout(900);
    assert.equal(await rows(page).count(), 0);
    await page.goBack();
    await page.goBack();
    await rows(page).first().waitFor();
    assert.equal(await page.inputValue("#q"), "earthquake");
  }),

  check("markup in article data stays text", {}, async (page) => {
    const evil = '<img src=x onerror="window.hacked=1">';
    await page.route("**/api/news*", (route) =>
      route.fulfill({
        json: {
          query: { q: "x", timespan: "7d", country: null }, fetchedAt: Date.now(),
          stale: true, sample: false, capped: false, coveredFrom: null,
          articles: [{ url: "https://a.test/", title: evil, seenAt: Date.now(), image: null, domain: evil, language: evil, country: "France", relevance: 1 }],
        },
      }),
    );
    await open(page);
    assert.equal(await page.locator(".headline").textContent(), evil);
    await page.locator("path.dot").hover();
    await page.locator(".leaflet-tooltip").waitFor();
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    assert.match(await page.locator("#status").textContent(), /earlier result/);
  }),

  check("the theme follows the system until it is changed", { colorScheme: "dark" }, async (page) => {
    await open(page);
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(await background(), "rgb(13, 32, 33)");
    await page.click("#theme");
    await page.reload();
    assert.equal(await background(), "rgb(239, 245, 244)");
  }),

  check("a phone shows stories and the map in turn, without sideways scrolling", { viewport: { width: 360, height: 700 }, hasTouch: true }, async (page) => {
    for (const path of ["/", "/?q=earthquake&timespan=7d"]) {
      await open(page, path);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path);
      assert.equal(await page.locator("#map").isVisible(), false);
      await page.check('#tabs input[value="map"]', { force: true });
      assert.ok(await page.locator("#map").isVisible());
      assert.equal(await page.locator("#feed-area").isVisible(), false);
      // Drawn while hidden, the circles would all be the smallest size.
      await page.waitForFunction(() => new Set(Array.from(document.querySelectorAll("path.dot"), (p) => p.getBBox().width.toFixed(0))).size > 2);
    }
  }),

  check("the home page shows the most covered stories", {}, async (page) => {
    await open(page, "/");
    assert.match(await page.locator("#summary").textContent(), /^Most covered in the last/);
    const outlets = await page.locator(".spread > span").allTextContents();
    assert.ok(outlets.length > 3 && outlets.every((t) => /^\d+ outlets/.test(t)));
    assert.equal(await page.locator("#timespan").isVisible(), false);
    await page.locator(".pill", { hasText: "earthquake" }).click();
    await page.waitForURL(/q=earthquake/);
    await page.getByText(/^\d+ stories from/).waitFor();
    await page.click("#home");
    await page.getByText("Most covered in the last").waitFor();
    assert.equal(new URL(page.url()).search, "");
    await page.goBack();
    await page.getByText(/^\d+ stories from/).waitFor();
  }),

  check("opening a story lists its reports, and shows only it on the map", {}, async (page) => {
    await open(page);
    await page.selectOption("#sort", "covered");
    const dots = await page.locator("path.dot").count();
    const all = await total(page);
    const toggle = page.locator(".spread").first();
    await toggle.focus();
    await page.keyboard.press("Enter");
    const reports = await page.locator(".reports .report").count();
    assert.ok(reports > 1);
    assert.equal(await toggle.getAttribute("aria-expanded"), "true");
    assert.ok(await toggle.evaluate((b) => b === document.activeElement), "focus stays");
    assert.ok((await page.locator("path.dot").count()) < dots);
    assert.equal(await total(page), all, "the list is not filtered");
    await page.getByRole("button", { name: "Show all stories" }).click();
    assert.equal(await page.locator(".reports").count(), 0);
    assert.equal(await page.locator("path.dot").count(), dots);
  }),

  check("a search can be saved, found again and removed", {}, async (page) => {
    await page.route("**/api/counts*", (route) => {
      const asked = new URL(route.request().url()).searchParams.getAll("s");
      return route.fulfill({ json: { counts: asked.map(() => 12) } });
    });
    await open(page, "/?q=earthquake&timespan=7d&country=France");
    await page.click("#save");
    assert.equal(await page.locator("#save").getAttribute("aria-pressed"), "true");
    await page.goto(`${base}/`);
    await page.locator(".pill", { hasText: "earthquake, 7d12 new" }).click();
    await page.getByText(/^\d+ stories from/).waitFor();
    await page.click("#home");
    const pill = page.locator(".pill", { hasText: "earthquake, 7d" });
    await pill.click();
    await page.click("#save");
    await page.click("#home");
    await page.locator(".pill", { hasText: "climate change" }).waitFor();
    assert.equal(await pill.count(), 0);
  }),

  check("new articles wait for a click", {}, async (page) => {
    await page.clock.install();
    await page.route("**/api/news?*quick=1*", async (route) => {
      const json = await (await page.request.get(`${base}/api/news?q=earthquake&timespan=7d`)).json();
      const fresh = { ...json.articles[0], url: "https://new.test/", title: "Entirely fresh report from nowhere", seenAt: Date.now() + 1e6 };
      await route.fulfill({ json: { ...json, articles: [fresh, ...json.articles] } });
    });
    await open(page);
    const all = await total(page);
    await page.locator("#feed").evaluate((list) => (list.scrollTop = 90));
    await page.clock.runFor(121_000);
    await page.locator("#new-articles", { hasText: "Show 1 new article" }).waitFor();
    assert.equal(await total(page), all);
    assert.equal(await page.locator("#feed").evaluate((list) => list.scrollTop), 90);
    await page.click("#new-articles");
    assert.equal(await page.locator(".headline").first().textContent(), "Entirely fresh report from nowhere");
    assert.equal(await total(page), all + 1);
    assert.equal(await page.locator("#new-articles").isVisible(), false);
  }),

  check("the chart marks hours that may be incomplete, and the page explains it", {}, async (page) => {
    await page.route("**/api/news*", async (route) => {
      const json = await (await route.fetch()).json();
      await route.fulfill({ json: { ...json, sample: false, capped: true, coveredFrom: Date.now() - 86_400_000 } });
    });
    await open(page);
    assert.ok(await page.locator(".gap").isVisible());
    await page.click("#about");
    await page.getByText("Coverage is incomplete before").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#about-text").isVisible(), false);
  }),

  check("old addresses still work, and bad requests are refused", {}, async (page) => {
    await open(page, "/index.php?q=earthquake&timespan=7d&country=France");
    assert.equal(new URL(page.url()).pathname, "/");
    const get = (path) => page.request.get(base + path);
    assert.equal((await get("/api/news")).status(), 400);
    assert.equal((await get("/api/news?q=never-searched&quick=1")).status(), 204, "quick answers never ask GDELT");
    assert.deepEqual(await (await get("/api/counts?s=q%3Da%26since%3D0")).json(), { counts: [null] });
    assert.equal((await get("/api/counts?s=q%3D")).status(), 400);
    assert.equal((await get(`/api/counts?${"s=q%3Da&".repeat(21)}`)).status(), 400);
    assert.equal((await get("/api/news?q=a&timespan=9y")).status(), 400);
    assert.equal((await get("/api/news?q=a&country=Atlantis")).status(), 400);
    assert.equal((await get("/..%2f..%2fpackage.json")).status(), 404);
    assert.equal((await page.request.post(`${base}/api/news`)).status(), 405);
  }),
]);

await browser.close();
server.kill();
console.log(failed === 0 ? "All browser checks passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
