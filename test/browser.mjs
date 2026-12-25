// Drives the built app in Chromium on sample data. Needs Playwright, which is
// preinstalled in Claude Code cloud sessions: npm run test:browser
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";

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

const HOUR = 3_600_000;
const cards = (page) => page.locator(".card");
const open = async (page, path = "/?q=earthquake&timespan=7d") => {
  await page.goto(base + path);
  await cards(page).first().waitFor();
};
const search = async (page, text) => {
  await page.fill("#q", text);
  await page.press("#q", "Enter");
};
const number = async (page, pattern) => Number(pattern.exec(await page.locator("#status").textContent())[1].replace(",", ""));
const articles = (page) => number(page, /([\d,]+) articles?, updated/);
const stories = (page) => number(page, /([\d,]+) stor(?:y|ies),/);
const globe = (page) => page.locator("#globe").getAttribute("aria-label");
const places = async (page) => Number(/from (\d+)/.exec(await globe(page))?.[1] ?? 0);
const title = (page) => page.locator("#title").textContent();
const pickCountry = async (page) => {
  const value = await page.locator("#country option").nth(1).getAttribute("value");
  await page.selectOption("#country", value);
  return value;
};
/** Scroll the panel until everything in it is drawn. */
const drawAll = async (page, count) => {
  const rows = page.locator("#panel li");
  const end = Date.now() + 10_000;
  for (let drawn = 0; drawn < count; drawn = await rows.count()) {
    assert.ok(Date.now() < end, `only ${drawn} of ${count} rows were drawn`);
    await page.locator(".panel-body").evaluate((list) => (list.scrollTop = list.scrollHeight));
    await page.waitForTimeout(30);
  }
  return rows.count();
};

const checks = [
  ["a search shows its stories, and labels sample data", {}, async (page) => {
    await open(page);
    assert.equal(await title(page), "earthquake");
    assert.match(await page.locator("#status").textContent(), /Recorded articles/);
    assert.ok((await places(page)) > 5);
    assert.ok((await stories(page)) < (await articles(page)));
    assert.ok((await cards(page).count()) < 20, "only the cards near the view exist");
    await page.locator("#strip").evaluate((s) => (s.scrollLeft = s.scrollWidth));
    await page.waitForFunction((n) => [...document.querySelectorAll(".card")].some((c) => c.style.transform.includes(`${(n - 1) * 254}px`)), await stories(page));
    await page.click("#all");
    assert.equal(await page.locator("#panel li").count(), 40);
    assert.equal(await drawAll(page, await stories(page)), await stories(page));
  }],

  ["a country can be chosen, shared, reloaded and cleared", {}, async (page) => {
    await open(page);
    const all = await articles(page);
    const country = await pickCountry(page);
    assert.ok((await articles(page)) < all);
    assert.equal(new URL(page.url()).searchParams.get("country"), country);
    await page.reload();
    await cards(page).first().waitFor();
    assert.equal(await page.locator("#country").inputValue(), country);
    await page.click("#clear");
    assert.equal(await articles(page), all);
    assert.equal(new URL(page.url()).searchParams.get("country"), null);
  }],

  ["clicking a country on the globe filters by it, and dragging turns the globe", { reducedMotion: "reduce" }, async (page) => {
    await open(page);
    const all = await articles(page);
    const box = await page.locator("#stage").boundingBox();
    const tip = page.locator(".tip");
    const find = async () => {
      for (let y = 0.25; y < 0.8; y += 0.06) {
        for (let x = 0.3; x < 0.75; x += 0.05) {
          await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
          if ((await tip.isVisible()) && /[1-9]\d* report/.test(await tip.textContent())) return tip.locator("strong").textContent();
        }
      }
      assert.fail("no country with reports was found on the globe");
    };
    const name = await find();
    await page.mouse.down();
    await page.mouse.up();
    assert.equal(await page.locator("#country").inputValue(), name);
    assert.ok((await articles(page)) < all);
    assert.equal(await page.locator("#follow").isVisible(), false);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    assert.equal(await page.locator("#country").inputValue(), name, "a drag is not a click");
    await page.click("#follow");
    assert.equal(await page.locator("#follow").isVisible(), false);
  }],

  ["going back in time shows only what was known then", {}, async (page) => {
    await open(page);
    const all = await articles(page);
    await page.locator("#scrub").focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await page.locator("#latest").textContent(), "Jump to latest");
    const box = await page.locator("#scrub").boundingBox();
    await page.mouse.click(box.x + box.width * 0.4, box.y + 20);
    const then = await articles(page);
    assert.ok(then > 0 && then < all);
    await page.keyboard.press("Home");
    await page.getByRole("button", { name: "Jump to latest" }).last().click();
    assert.equal(await articles(page), all);
  }],

  ["play runs through the news and stops at the latest", {}, async (page) => {
    await page.clock.install();
    await open(page);
    const all = await articles(page);
    await page.click("#play");
    assert.equal(await page.locator("#play").getAttribute("aria-label"), "Pause");
    await page.clock.runFor(2500);
    const some = await articles(page);
    assert.ok(some < all);
    await page.click("#play");
    await page.clock.runFor(2500);
    assert.equal(await articles(page), some, "paused");
    await page.click("#play");
    await page.clock.runFor(15_000);
    assert.equal(await articles(page), all);
    assert.equal(await page.locator("#play").getAttribute("aria-label"), "Play from the start");
  }],

  ["the order of stories can be changed", {}, async (page) => {
    await open(page);
    const count = async () => Number(await cards(page).first().locator("b").textContent());
    assert.ok((await count()) > 1);
    const [before, all] = [await cards(page).first().locator(".card-title").textContent(), await stories(page)];
    await page.check('#rank input[value="newest"]', { force: true });
    await page.check('#rank input[value="rising"]', { force: true });
    assert.ok((await stories(page)) < all);
    await page.check('#rank input[value="covered"]', { force: true });
    assert.equal(await page.locator('.card[style*="translateX(0px)"] .card-title').textContent(), before);
  }],

  ["a story can be picked, read and left again", {}, async (page) => {
    await open(page);
    const [all, everywhere] = [await articles(page), await places(page)];
    const card = page.locator('.card[style*="translateX(0px)"]');
    const name = await card.locator(".card-title").textContent();
    await card.focus();
    await page.keyboard.press("Enter");
    assert.equal(await title(page), name);
    assert.ok((await places(page)) < everywhere, "the globe shows only it");
    assert.equal(await articles(page), all, "the other stories stay");
    await page.click("#read");
    assert.ok((await page.locator("#panel .report").count()) > 1);
    assert.equal(await page.locator("#panel .report").first().getAttribute("rel"), "noopener noreferrer");
    assert.equal(await page.locator("#panel b", { hasText: "First report" }).count(), 1);
    await page.click('[data-tab="headlines"]');
    assert.ok((await page.locator("#panel .wording").count()) > 0);
    await page.click('[data-tab="countries"]');
    const place = page.locator("#panel .place").first();
    await place.click();
    assert.equal(await place.getAttribute("aria-pressed"), "true");
    await place.click();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#panel").isVisible(), false);
    assert.ok(await page.locator("#read").evaluate((b) => b === document.activeElement), "focus returns");
    await page.click("#back");
    assert.equal(await title(page), "earthquake");
    assert.equal(await places(page), everywhere);
  }],

  ["arrow keys and buttons move between stories", {}, async (page) => {
    await open(page, "/");
    const first = await title(page);
    await page.click("#next");
    const second = await title(page);
    assert.notEqual(second, first);
    await page.locator('.card[aria-pressed="true"]').focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await title(page), first);
    await page.keyboard.press("ArrowRight");
    assert.equal(await title(page), second);
    assert.ok(await page.locator('.card[aria-pressed="true"]').evaluate((c) => c === document.activeElement));
  }],

  ["sharing copies the link, and Esc closes the dialog", {}, async (page) => {
    await open(page);
    await page.click("#share");
    assert.equal(await page.locator("#share-links a").count(), 4);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#share-dialog").isVisible(), false);
    await page.click("#share");
    await page.click("#copy");
    await page.locator("#toast.is-shown").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), page.url());
  }],

  ["headlines are translated in place, and can be switched back", {}, async (page) => {
    await page.route("**/api/translations*", async (route) => {
      const url = route.request().url().replace("translations", "news");
      const { articles } = await (await page.request.get(url)).json();
      const lines = articles.filter((a) => a.language !== "English").map((a) => ({ url: a.url, title: `EN <b>${a.title}` }));
      await route.fulfill({ body: `${JSON.stringify(lines.slice(0, 9))}\n${JSON.stringify(lines.slice(9))}\n` });
    });
    await open(page);
    await page.locator(".card-title", { hasText: /^EN <b>/ }).first().waitFor();
    await page.click("#read");
    await page.waitForFunction(() => document.querySelector("#translating").textContent === "");
    await drawAll(page, await articles(page));
    const english = page.locator("#panel .report", { hasText: /^EN <b>/ });
    const foreign = await page.locator("#panel .swap").count();
    assert.ok(foreign > 10);
    assert.equal(await english.count(), foreign);
    await page.locator("#panel .swap").first().click();
    assert.equal(await english.count(), foreign - 1);
    await page.click("#share");
    const [file] = await Promise.all([page.waitForEvent("download"), page.click("#export-json")]);
    assert.ok(JSON.parse(await readFile(await file.path(), "utf8")).every((a) => a.titleEnglish));
    await page.keyboard.press("Escape");
    await page.uncheck("#english");
    assert.equal(await english.count(), 0);
    await page.reload();
    await cards(page).first().waitFor();
    assert.equal(await page.locator("#english").isChecked(), false);
    assert.equal(await page.locator(".card-title", { hasText: /^EN <b>/ }).count(), 0);
  }],

  ["exports exactly the articles shown", {}, async (page) => {
    await open(page);
    await pickCountry(page);
    const shown = await articles(page);
    for (const [button, count] of [
      ["#export-json", (text) => JSON.parse(text).length],
      ["#export-csv", (text) => text.trim().split("\r\n").length - 1],
    ]) {
      await page.click("#share");
      const [file] = await Promise.all([page.waitForEvent("download"), page.click(button)]);
      assert.equal(count(await readFile(await file.path(), "utf8")), shown, button);
    }
  }],

  ["empty, rejected and failed searches explain themselves", {}, async (page) => {
    await open(page);
    await search(page, "nothing");
    await page.getByText("Nothing about nothing in the sample data").waitFor();
    assert.equal(await globe(page), "Globe, with no reports");
    assert.equal(await cards(page).count(), 0);
    await search(page, "xy");
    await page.getByText("That search did not work").waitFor();
    await search(page, "fail");
    await page.getByText("GDELT did not answer").waitFor();
    await page.getByRole("button", { name: "Try again" }).waitFor();
    await search(page, "earthquake");
    await cards(page).first().waitFor();
    await search(page, "   ");
    assert.equal(await page.locator("#q").evaluate((q) => q.validity.valid), false);
  }],

  ["a busy GDELT is retried without being asked", {}, async (page) => {
    let calls = 0;
    await page.route("**/api/news*", (route) =>
      ++calls === 1
        ? route.fulfill({ status: 503, json: { error: { code: "upstream_busy", message: "Busy", retryAfter: 1 } } })
        : route.continue(),
    );
    await page.goto(`${base}/?q=earthquake&timespan=7d`);
    await page.getByText("This page will try again").waitFor();
    await cards(page).first().waitFor();
    assert.equal(calls, 2);
  }],

  ["quick results show first, and GDELT's are added without losing the place", {}, async (page) => {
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
    assert.equal(await articles(page), 40);
    await page.getByText("this page will try it again").waitFor();
    await page.getByText("Checking GDELT for more").waitFor();
    const country = await pickCountry(page);
    await page.click("#all");
    await page.locator(".panel-body").evaluate((list) => (list.scrollTop = 60));
    const before = await articles(page);
    release();
    await page.waitForFunction(() => document.querySelector("#progress").hidden);
    assert.ok((await articles(page)) > before);
    assert.equal(await page.locator("#country").inputValue(), country);
    assert.equal(await page.locator(".panel-body").evaluate((list) => list.scrollTop), 60);
  }],

  ["a newer search wins over a slower earlier one", {}, async (page) => {
    await open(page);
    await page.route("**/api/news?q=slow*", async (route) => {
      await new Promise((r) => setTimeout(r, 700));
      await route.continue().catch(() => undefined);
    });
    await search(page, "slow");
    await search(page, "nothing");
    await page.getByText("Nothing about nothing").waitFor();
    await page.waitForTimeout(900);
    assert.equal(await cards(page).count(), 0);
    await page.goBack();
    await page.goBack();
    await cards(page).first().waitFor();
    assert.equal(await page.inputValue("#q"), "earthquake");
  }],

  ["markup in article data stays text", {}, async (page) => {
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
    assert.equal(await page.locator(".card-title").textContent(), evil);
    await cards(page).click();
    assert.equal(await title(page), evil);
    assert.equal(await page.locator("#read-one").getAttribute("href"), "https://a.test/");
    await page.click("#all");
    for (const tab of ["reports", "headlines", "countries"]) await page.click(`[data-tab="${tab}"]`);
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    assert.match(await page.locator("#status").textContent(), /earlier result/);
  }],

  ["the theme follows the system until it is changed", { colorScheme: "dark" }, async (page) => {
    await open(page);
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(await background(), "rgb(13, 16, 38)");
    await page.click("#theme");
    await page.reload();
    assert.equal(await background(), "rgb(230, 233, 246)");
  }],

  ["a phone fits everything, without sideways scrolling", { viewport: { width: 360, height: 700 }, hasTouch: true }, async (page) => {
    for (const path of ["/", "/?q=earthquake&timespan=7d"]) {
      await open(page, path);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path);
      const stage = await page.locator("#stage").boundingBox();
      assert.ok(stage.height > 80, `the globe has only ${stage.height}px`);
      const dock = await page.locator("#dock").boundingBox();
      assert.ok(dock.y + dock.height <= 700, "the controls are in view");
      const [hero, controls] = [await page.locator("#hero").boundingBox(), await page.locator("#stories").boundingBox()];
      assert.ok(hero.y + hero.height <= controls.y + 1, "nothing overlaps");
    }
    await page.click("#all");
    await page.locator("#panel .story").nth(1).click();
    assert.equal(await page.locator("#panel").isVisible(), false, "picking a story shows it");
    assert.notEqual(await title(page), "earthquake");
  }],

  ["the home page shows the most covered stories", {}, async (page) => {
    await open(page, "/");
    assert.equal(await title(page), await page.locator('.card[aria-pressed="true"] .card-title').textContent());
    const outlets = await page.locator(".card b").allTextContents();
    assert.ok(outlets.length > 3 && outlets.every((t) => Number(t) >= 1));
    assert.equal(await page.locator("#timespan").isVisible(), false);
    await page.click("#q");
    await page.locator(".suggestion", { hasText: "earthquake" }).click();
    await page.waitForURL(/q=earthquake/);
    await page.waitForFunction(() => document.querySelector("#title").textContent === "earthquake");
    await page.click("#home");
    await cards(page).first().waitFor();
    assert.equal(new URL(page.url()).search, "");
    await page.goBack();
    await page.waitForFunction(() => document.querySelector("#title").textContent === "earthquake");
  }],

  ["a search can be saved, found again and removed", {}, async (page) => {
    await page.route("**/api/counts*", (route) => {
      const asked = new URL(route.request().url()).searchParams.getAll("s");
      return route.fulfill({ json: { counts: asked.map(() => 12) } });
    });
    await open(page, "/?q=earthquake&timespan=7d&country=France");
    await page.click("#save");
    assert.equal(await page.locator("#save").getAttribute("aria-pressed"), "true");
    await page.goto(`${base}/`);
    await page.locator("#fresh", { hasText: "12 new" }).waitFor();
    const saved = page.locator(".suggestion", { hasText: "earthquake, last 7 days" });
    await page.click("#q");
    await saved.click();
    await page.waitForURL(/q=earthquake/);
    await page.click("#save");
    await page.click("#home");
    await page.click("#q");
    await page.locator(".suggestion", { hasText: "climate change" }).waitFor();
    assert.equal(await saved.count(), 0);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#suggest").isVisible(), false);
  }],

  ["a story can be saved, and found again after it has left the news", {}, async (page) => {
    await open(page, "/");
    await page.check('#rank input[value="saved"]', { force: true });
    await page.getByText("No saved stories yet").waitFor();
    await page.getByRole("button", { name: "See the top stories" }).click();
    const name = await title(page);
    await page.click("#keep");
    await page.route("**/api/top*", async (route) => {
      const json = await (await route.fetch()).json();
      await route.fulfill({ json: { ...json, stories: json.stories.slice(1) } });
    });
    await page.reload();
    await cards(page).first().waitFor();
    assert.notEqual(await title(page), name);
    await page.check('#rank input[value="saved"]', { force: true });
    assert.equal(await title(page), name);
    assert.equal(await cards(page).count(), 1);
    await page.click("#keep");
    await page.getByText("No saved stories yet").waitFor();
  }],

  ["new articles wait for a click", {}, async (page) => {
    await page.clock.install();
    await page.route("**/api/news?*quick=1*", async (route) => {
      const json = await (await page.request.get(`${base}/api/news?q=earthquake&timespan=7d`)).json();
      const fresh = { ...json.articles[0], url: "https://new.test/", title: "Entirely fresh report from nowhere", seenAt: Date.now() + 1000 };
      await route.fulfill({ json: { ...json, articles: [fresh, ...json.articles] } });
    });
    await open(page);
    const all = await articles(page);
    await page.click("#all");
    await page.locator(".panel-body").evaluate((list) => (list.scrollTop = 90));
    await page.clock.runFor(121_000);
    await page.locator("#new-articles", { hasText: "Show 1 new article" }).waitFor();
    assert.equal(await articles(page), all);
    assert.equal(await page.locator(".panel-body").evaluate((list) => list.scrollTop), 90);
    await page.click("#new-articles");
    assert.equal(await articles(page), all + 1);
    await page.check('#rank input[value="newest"]', { force: true });
    assert.equal(await page.locator('.card[style*="translateX(0px)"] .card-title').textContent(), "Entirely fresh report from nowhere");
    assert.equal(await page.locator("#new-articles").isVisible(), false);
  }],

  ["the chart marks hours that may be incomplete, and the page explains it", {}, async (page) => {
    await page.route("**/api/news*", async (route) => {
      const json = await (await route.fetch()).json();
      await route.fulfill({ json: { ...json, sample: false, capped: true, coveredFrom: Date.now() - 24 * HOUR } });
    });
    await open(page);
    assert.ok(await page.locator(".gap").isVisible());
    await page.click("#about");
    await page.getByText("Coverage is incomplete before").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#about-text").isVisible(), false);
  }],

  ["old addresses still work, and bad requests are refused", {}, async (page) => {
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
  }],
];

// Every page draws a globe, so only a few run at once.
const queue = checks.values();
await Promise.all(
  Array.from({ length: Math.max(2, availableParallelism()) }, async () => {
    for (const [name, options, run] of queue) await check(name, options, run);
  }),
);

await browser.close();
server.kill();
console.log(failed === 0 ? "All browser checks passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
