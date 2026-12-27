// Drives the built app in Chromium on sample data. Run npm run test:browser.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { workflows } from "./workflows.mjs";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("Playwright is not installed. Run: npm ci && npx playwright install chromium");
  process.exit(1);
}

// Don't inherit the operator's model credentials, public-site options or archive path.
const sampleEnv = { PATH: process.env.PATH, PORT: "0", HOST: "127.0.0.1", GDELT_FIXTURE: "1", GDELT_RATE_LIMIT: "1000" };
const server = spawn(process.execPath, ["dist/server.js"], {
  env: sampleEnv,
  stdio: ["ignore", "pipe", "inherit"],
});
const [line] = await once(server.stdout, "data");
const base = /http:\S+/.exec(String(line))[0];
// A second copy, set up as a public site.
const folder = await mkdtemp(join(tmpdir(), "gdelt-tracker-test-"));
const removed = join(folder, "removed");
await writeFile(removed, "");
const publicServer = spawn(process.execPath, ["dist/server.js"], {
  env: { ...sampleEnv, PUBLIC_SITE: "1", SITE_NAME: "Example & News", CONTACT: "remove@example.com", REMOVED_FILE: removed },
  stdio: ["ignore", "pipe", "inherit"],
});
const [publicLine] = await once(publicServer.stdout, "data");
const publicBase = /http:\S+/.exec(String(publicLine))[0];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH }).catch(async (error) => {
  server.kill();
  publicServer.kill();
  await rm(folder, { recursive: true, force: true });
  throw error;
});
let failed = 0;

async function check(name, options, run) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  // Publishers' images are not under test.
  await context.route((url) => ![base, publicBase].includes(url.origin), (route) => route.abort());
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
    await context.close().catch(() => undefined);
  }
}

const HOUR = 3_600_000;
const cards = (page) => page.locator(".story");
const links = (page) => page.locator(".story-link");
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
/** Scroll until everything in a list is drawn. */
const drawAll = async (page, rows, count) => {
  const end = Date.now() + 10_000;
  for (let drawn = 0; drawn < count; drawn = await rows.count()) {
    assert.ok(Date.now() < end, `only ${drawn} of ${count} rows were drawn`);
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(30);
  }
  return rows.count();
};
const openStory = async (page, at = 0) => {
  const name = await links(page).nth(at).textContent();
  await links(page).nth(at).click();
  await page.locator("#story-title").waitFor();
  return name;
};
const storyTitle = (page) => page.locator("#story-title").textContent();
const rowOf = (page, name) => page.locator(".story", { has: page.getByRole("link", { name, exact: true }) });

const checks = [
  ["a search shows its stories, and labels sample data", {}, async (page) => {
    await open(page);
    assert.equal(await title(page), "earthquake");
    assert.match(await page.locator("#status").textContent(), /Recorded articles/);
    assert.ok((await places(page)) > 5);
    assert.ok((await stories(page)) < (await articles(page)));
    assert.equal(await cards(page).count(), 20, "only the first rows exist");
    await page.check('#rank input[value="relevance"]', { force: true });
    assert.ok((await page.locator(".story-link mark").count()) > 3, "the searched word is marked");
    assert.equal(await drawAll(page, cards(page), await stories(page)), await stories(page));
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

  ["clicking a country on the full globe filters by it, and dragging turns the globe", { reducedMotion: "reduce" }, async (page) => {
    await open(page);
    const all = await articles(page);
    await page.click("#expand");
    assert.ok((await page.locator("#side").boundingBox()).height >= 800, "it fills the page");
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
    await page.keyboard.press("Escape");
    assert.ok(await cards(page).first().isVisible());
    assert.ok(await page.locator("#expand").evaluate((b) => b === document.activeElement), "focus returns");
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
    await page.click("#play");
    // The live clock can tick while Playwright moves the pointer. Compare
    // the position at the actual pause with the position after more time.
    assert.equal(await page.locator("#play").getAttribute("aria-label"), "Play");
    const some = await articles(page);
    const position = await page.inputValue("#scrub");
    assert.ok(some > 0 && some < all);
    await page.clock.runFor(2500);
    assert.equal(await page.inputValue("#scrub"), position, "paused timeline");
    assert.equal(await articles(page), some, "paused articles");
    await page.click("#play");
    await page.clock.runFor(15_000);
    assert.equal(await articles(page), all);
    assert.equal(await page.locator("#play").getAttribute("aria-label"), "Play from the start");
  }],

  ["the order of stories can be changed", {}, async (page) => {
    await open(page);
    const [before, all] = [await links(page).first().textContent(), await stories(page)];
    await page.check('#rank input[value="newest"]', { force: true });
    assert.notEqual(await links(page).first().textContent(), before);
    await page.check('#rank input[value="rising"]', { force: true });
    assert.ok((await stories(page)) < all);
    await page.check('#rank input[value="covered"]', { force: true });
    assert.equal(await links(page).first().textContent(), before);
  }],

  ["a story opens at its own address, and Back returns to the same place in the list", {}, async (page) => {
    await open(page);
    const everywhere = await places(page);
    await page.evaluate(() => scrollTo(0, 900));
    const visible = await page.evaluate(() => [...document.querySelectorAll(".story-link")].findIndex((l) => l.getBoundingClientRect().top > 200));
    const name = await openStory(page, visible);
    const place = await page.evaluate(() => scrollY);
    assert.equal(place, 0);
    assert.equal(await storyTitle(page), name);
    assert.ok((await places(page)) < everywhere, "the globe shows only it");
    assert.ok(new URL(page.url()).searchParams.get("story"));
    assert.match(await page.locator("#read").getAttribute("href"), /^https?:/);
    assert.equal(await page.locator("#read").getAttribute("rel"), "noopener noreferrer");
    await page.goBack();
    await cards(page).first().waitFor();
    assert.ok((await page.evaluate(() => scrollY)) > 600, "the list is where it was");
    assert.equal(await places(page), everywhere);
    await page.goForward();
    await page.locator("#story-title").waitFor();
    await page.reload();
    await page.locator("#story-title").waitFor();
    assert.equal(await storyTitle(page), name, "the address can be shared");
    await page.click("#back");
    await cards(page).first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get("story"), null);
    await page.goto(`${base}/?q=earthquake&timespan=7d&story=gone`);
    await page.locator("#missing").waitFor();
  }],

  ["an open story lists its reports, and what each outlet says", {}, async (page) => {
    // Recorded results have no summaries.
    await page.route("**/api/news*", async (route) => {
      const json = await (await route.fetch()).json();
      const texts = ["A strong earthquake shook buildings early on Monday, officials said.", "Residents ran outside as walls cracked across the whole province.", ""];
      const first = json.articles[0];
      const reports = Array.from({ length: 5 }, (_, i) => ({ ...first, url: `https://o${i}.test/a`, domain: `o${i}.test`, title: "Strong earthquake shakes Freedonia province", language: "English", country: "France", summary: texts[Math.max(0, i - 2)], image: null }));
      await route.fulfill({ json: { ...json, articles: [...reports, ...json.articles] } });
    });
    await open(page);
    await links(page).filter({ hasText: "Freedonia" }).click();
    assert.equal(await page.locator(".accounts > li").count(), 2);
    assert.match(await page.locator(".accounts summary").textContent(), /2 others with this text/);
    assert.equal(await page.locator(".reports > li").count(), 5);
    assert.equal(await page.locator(".reports b", { hasText: "First report" }).count(), 1);
    assert.match(await page.locator(".intro").textContent(), /officials said/);
  }],

  ["read stories are dimmed, can be hidden, and come back with new reports", {}, async (page) => {
    await open(page, "/");
    const all = await cards(page).count();
    const name = await openStory(page);
    await page.click("#back");
    assert.match(await rowOf(page, name).getAttribute("class"), /is-read/);
    if (!(await page.locator("#hide-read").isVisible())) await page.click("#filters-toggle");
    await page.check("#hide-read");
    assert.equal(await cards(page).count(), all - 1);
    await page.route("**/api/top*", async (route) => {
      const json = await (await route.fetch()).json();
      const story = json.stories.find((s) => s.some((a) => a.title === name));
      story.unshift({ ...story[0], url: "https://later.test/", domain: "later.test", title: name, seenAt: Date.now() });
      await route.fulfill({ json });
    });
    await page.reload();
    await rowOf(page, name).waitFor();
    assert.match(await rowOf(page, name).locator(".gained").textContent(), /1 new report since you read it/);
    assert.equal(await page.locator("#hide-read").isChecked(), true);
  }],

  ["an outlet can be hidden and brought back", {}, async (page) => {
    await open(page);
    const all = await articles(page);
    await openStory(page);
    const dots = page.locator(".reports [data-outlet]").first();
    const outlet = await dots.getAttribute("data-outlet");
    await dots.click();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.locator("#toast.is-shown", { hasText: "is hidden" }).waitFor();
    assert.equal(await page.locator(`.reports [data-outlet="${outlet}"]`).count(), 0);
    await page.goto(`${base}/?q=earthquake&timespan=7d`);
    await cards(page).first().waitFor();
    assert.ok((await articles(page)) < all);
    await page.click("#outlets");
    await page.click("#outlets-list li button");
    await page.keyboard.press("Escape");
    assert.equal(await articles(page), all);
  }],

  ["a preferred outlet supplies the headline", {}, async (page) => {
    await open(page);
    await openStory(page);
    const row = page.locator(".reports > li").last();
    const [own, outlet] = [await row.locator(".report").textContent(), await row.locator("[data-outlet]").getAttribute("data-outlet")];
    await page.evaluate((o) => localStorage.setItem("outlets", JSON.stringify([[o, "prefer"]])), outlet);
    await page.reload();
    await page.locator("#story-title").waitFor();
    const wanted = await page.locator(".reports > li", { has: page.locator(`[data-outlet="${outlet}"]`) }).locator(".report").allTextContents();
    assert.ok(wanted.includes(own) && wanted.includes(await storyTitle(page)));
  }],

  ["sections have their own address and stories", {}, async (page) => {
    await page.route("**/api/top?section=business", async (route) => {
      const json = await (await page.request.get(`${base}/api/top`)).json();
      await route.fulfill({ json: { ...json, stories: json.stories.slice(1, 3) } });
    });
    await open(page, "/");
    await page.click('[data-tab="business"]');
    await page.waitForFunction(() => document.querySelectorAll(".story").length === 2);
    assert.equal(await title(page), "Business");
    assert.equal(new URL(page.url()).search, "?section=business");
    assert.equal(await page.locator('[aria-current="page"]').textContent(), "Business");
    await openStory(page);
    await page.click("#back");
    assert.equal(new URL(page.url()).search, "?section=business");
    await page.goBack();
    await page.waitForFunction(() => document.querySelector("#title").textContent === "Top stories");
  }],

  ["the keyboard moves between stories, and Esc goes back", {}, async (page) => {
    await open(page, "/");
    const names = await links(page).allTextContents();
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    await page.keyboard.press("Enter");
    await page.locator("#story-title").waitFor();
    assert.equal(await storyTitle(page), names[1]);
    await page.keyboard.press("k");
    assert.equal(await storyTitle(page), names[0]);
    await page.click("#next-story");
    assert.equal(await storyTitle(page), names[1]);
    await page.keyboard.press("Escape");
    await cards(page).first().waitFor();
    assert.equal(new URL(page.url()).search, "");
    await page.keyboard.press("/");
    assert.ok(await page.locator("#q").evaluate((q) => q === document.activeElement));
  }],

  ["the full globe plays a story, and leads back to it", {}, async (page) => {
    await page.clock.install();
    await open(page, "/");
    const name = await openStory(page);
    const all = await places(page);
    await page.getByRole("button", { name: "Watch it spread" }).last().click();
    await page.clock.runFor(300);
    assert.equal(await page.locator("#shown").textContent(), name);
    assert.ok((await places(page)) <= all);
    await page.clock.runFor(15_000);
    assert.equal(await places(page), all);
    await page.click("#read-shown");
    assert.equal(await storyTitle(page), name);
    assert.ok(await page.locator("#main").evaluate((m) => !m.inert));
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
      const lines = articles.filter((a) => a.language !== "English").map((a) => ({ url: a.url, text: `EN <b>${a.title}` }));
      await route.fulfill({ body: `${JSON.stringify(lines.slice(0, 9))}\n${JSON.stringify(lines.slice(9))}\n` });
    });
    await open(page);
    const english = links(page).filter({ hasText: /^EN <b>/ });
    await english.first().waitFor();
    await page.waitForFunction(() => document.querySelector("#translating").textContent === "");
    await drawAll(page, cards(page), await stories(page));
    assert.ok((await english.count()) > 5);
    await english.first().click();
    assert.match(await storyTitle(page), /^EN <b>/);
    await page.locator("#story .swap").first().click();
    assert.doesNotMatch(await storyTitle(page), /^EN <b>/);
    await page.click("#back");
    await page.click("#share");
    const [file] = await Promise.all([page.waitForEvent("download"), page.click("#export-json")]);
    assert.ok(JSON.parse(await readFile(await file.path(), "utf8")).every((a) => a.titleEnglish));
    await page.keyboard.press("Escape");
    await page.uncheck("#english");
    assert.equal(await english.count(), 0);
    await page.reload();
    await cards(page).first().waitFor();
    assert.equal(await page.locator("#english").isChecked(), false);
    assert.equal(await english.count(), 0);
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
    await page.evaluate(() => scrollTo(0, 160));
    const before = await articles(page);
    release();
    await page.waitForFunction(() => document.querySelector("#progress").hidden);
    assert.ok((await articles(page)) > before);
    assert.equal(await page.locator("#country").inputValue(), country);
    assert.equal(await page.evaluate(() => scrollY), 160);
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

  ["an article text match is marked without inventing a snippet", { viewport: { width: 390, height: 844 } }, async (page) => {
    const fetchedAt = Date.now();
    await page.route("**/api/news*", (route) => route.fulfill({ json: {
      query: { q: "earthquake", timespan: "7d", country: null }, fetchedAt, pending: false,
      webNgrams: { from: fetchedAt - HOUR, to: fetchedAt, covered: false }, sample: false, capped: false, coveredFrom: null,
      articles: [{ url: "https://city.test/alert", domain: "city.test", title: "Officials update the coastal warning",
        language: "English", summary: "", country: "France", relevance: 0, image: null, inText: true, seenAt: fetchedAt }],
    } }));
    await open(page);
    await page.locator(".story .text-match").waitFor();
    assert.equal(await page.locator(".story .text-match").textContent(), "In article text");
    assert.equal(await page.locator(".story-summary").count(), 0);
    assert.match(await page.locator("#status").textContent(), /matches in article text/);
    await page.click("#about");
    assert.match(await page.locator("#about-text").textContent(), /GDELT Web NGrams/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }],

  ["markup in article data stays text", {}, async (page) => {
    const evil = '<img src=x onerror="window.hacked=1">';
    await page.route("**/api/news*", (route) =>
      route.fulfill({
        json: {
          query: { q: "x", timespan: "7d", country: null }, fetchedAt: Date.now(),
          stale: true, sample: false, capped: false, coveredFrom: null,
          articles: [{ url: "https://a.test/", title: evil, summary: `${evil} and more words about it`, seenAt: Date.now(), image: null, domain: evil, language: evil, country: "France", relevance: 1 }],
        },
      }),
    );
    await open(page);
    assert.equal(await links(page).textContent(), evil);
    await links(page).click();
    assert.equal(await storyTitle(page), evil);
    assert.equal(await page.locator("#read").getAttribute("href"), "https://a.test/");
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    await page.click("#back");
    assert.match(await page.locator("#status").textContent(), /earlier result/);
  }],

  ["the theme follows the system until it is changed", { colorScheme: "dark" }, async (page) => {
    await open(page);
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(await background(), "rgb(16, 22, 28)");
    await page.click("#theme");
    await page.reload();
    assert.equal(await background(), "rgb(252, 251, 248)");
  }],

  ["a phone shows the news first, without sideways scrolling", { viewport: { width: 360, height: 700 }, hasTouch: true }, async (page) => {
    const fits = async (what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), what);
    for (const path of ["/", "/?q=earthquake&timespan=7d"]) {
      await open(page, path);
      await fits(path);
      assert.equal(await page.locator("#globe").isVisible(), false);
      assert.ok((await links(page).first().boundingBox()).y < 700, "a headline is in view at once");
      await page.click("#open-globe");
      const [stage, dock] = [await page.locator("#stage").boundingBox(), await page.locator("#dock").boundingBox()];
      assert.ok(stage.height > 120, `the globe has only ${stage.height}px`);
      assert.ok(dock.y + dock.height <= 700, "the controls are in view");
      await fits("the globe");
      await page.click("#expand");
      await openStory(page);
      await fits("a story");
    }
  }],

  ["Top now keeps the server’s section order and supports switching to coverage and newest", {}, async (page) => {
    const fetchedAt = Date.now();
    const group = (key, title, hours, count) => Array.from({ length: count }, (_, i) => ({
      title, domain: `outlet${i}.test`, country: i % 2 ? "France" : "Peru",
      language: "English", relevance: 0, image: null, seenAt: fetchedAt - HOUR * hours,
      url: `https://outlet${i}.test/${key}`, summary: "",
    }));
    const stories = [group("first", "Satellite launch succeeds", 1, 4), group("wide", "Eclipse visible from shore", 5, 20),
      group("new", "Comet seen over the Pacific", 0.1, 3)];
    await page.route("**/api/top?section=science", (route) => route.fulfill({ json: { fetchedAt, hours: 12, stories, sample: false } }));
    await open(page, "/?section=science");
    assert.equal(await title(page), "Science");
    const first = () => links(page).first().textContent();
    assert.equal(await first(), stories[0][0].title);
    assert.equal(await page.locator(".story .section-label").first().textContent(), "Science");
    assert.ok(await page.isChecked('#rank input[value="top"]'));
    await page.check('#rank input[value="covered"]', { force: true });
    assert.equal(await first(), stories[1][0].title);
    await page.check('#rank input[value="newest"]', { force: true });
    assert.equal(await first(), stories[2][0].title);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.selectOption("#sort-mobile", "top");
    assert.equal(await first(), stories[0][0].title);
    await page.click("#about");
    assert.match(await page.locator("#about-text").textContent(), /publication date/);
    await page.keyboard.press("Escape");
  }],

  ["the roundup links to more stories and respects filters and sort changes", { viewport: { width: 390, height: 844 } }, async (page) => {
    await page.route("**/api/top", async (route) => {
      const json = await (await route.fetch()).json();
      const other = json.stories.pop().at(-1);
      json.highlights = [{ section: "science", title: "Satellite launch succeeds", story: "abcd123", seenAt: other.seenAt, outlets: 12 }];
      await route.fulfill({ json });
    });
    await open(page, "/");
    const extra = page.locator(".section-roundup");
    await extra.waitFor();
    assert.equal(await extra.locator(".roundup-headline").getAttribute("href"), "/story/abcd123/satellite-launch-succeeds");
    assert.equal(await extra.locator(".section-label").getAttribute("href"), "/?section=science");
    assert.match(await extra.textContent(), /12 outlets/);
    await page.selectOption("#sort-mobile", "newest");
    assert.equal(await extra.count(), 0);
    await page.selectOption("#sort-mobile", "top");
    await extra.waitFor();
    await page.setViewportSize({ width: 1280, height: 800 });
    if (!await page.isVisible("#country")) await page.click("#filters-toggle");
    await pickCountry(page);
    assert.equal(await extra.count(), 0);
  }],

  ["the home page shows the current edition and remembers search navigation", {}, async (page) => {
    await open(page, "/");
    assert.equal(await title(page), "Top stories");
    assert.ok((await cards(page).count()) > 3);
    assert.equal(await page.locator("#timespan").isVisible(), false);
    await page.locator(".topics .chip", { hasText: "earthquake" }).click();
    await page.waitForURL(/q=earthquake/);
    await page.waitForFunction(() => document.querySelector("#title").textContent === "earthquake");
    await cards(page).first().waitFor();
    await page.click("#home");
    await page.waitForFunction(() => document.querySelector("#title").textContent === "Top stories");
    assert.equal(new URL(page.url()).search, "");
    await page.goBack();
    await page.waitForFunction(() => document.querySelector("#title").textContent === "earthquake");
  }],

  ["a saved search becomes a topic on the home page", {}, async (page) => {
    await page.route("**/api/topics*", async (route) => {
      const { articles: found } = await (await page.request.get(`${base}/api/news?q=earthquake&timespan=7d&country=France`)).json();
      const asked = new URL(route.request().url()).searchParams.getAll("s");
      const stories = [{ outlets: 1, countries: 1, newest: Date.now(), articles: [found[0]] }];
      await route.fulfill({ json: { topics: asked.map(() => ({ fresh: 12, stories })) } });
    });
    await open(page, "/?q=earthquake&timespan=7d&country=France");
    await page.click("#save");
    assert.equal(await page.locator("#save").getAttribute("aria-pressed"), "true");
    await page.goto(`${base}/`);
    await page.locator("#fresh", { hasText: "12 new" }).waitFor();
    await page.locator(".topic", { hasText: "12 new" }).locator(".topic-story").click();
    await page.locator("#story-title").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("q"), "earthquake");
    await page.click("#back");
    await cards(page).first().waitFor();
    await page.click("#save");
    await page.click("#home");
    await page.locator(".topics .chip").first().waitFor();
    assert.equal(await page.locator(".topic").count(), 0);
    await page.click("#q");
    assert.ok(await page.locator("#suggest").isVisible());
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#suggest").isVisible(), false);
  }],

  ["a story can be saved, and found again after it has left the news", {}, async (page) => {
    await page.goto(`${base}/?section=saved`);
    await page.getByText("No saved stories yet").waitFor();
    await page.getByRole("button", { name: "See the top stories" }).click();
    await cards(page).first().waitFor();
    const name = await links(page).first().textContent();
    await cards(page).first().locator(".star").click();
    await page.route("**/api/top*", async (route) => {
      const json = await (await route.fetch()).json();
      await route.fulfill({ json: { ...json, stories: json.stories.slice(1) } });
    });
    await page.reload();
    await cards(page).first().waitFor();
    assert.notEqual(await links(page).first().textContent(), name);
    await page.click('[data-tab="saved"]');
    await page.waitForFunction(() => document.querySelectorAll(".story").length === 1);
    assert.equal(await links(page).textContent(), name);
    await cards(page).locator(".star").click();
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
    await page.evaluate(() => scrollTo(0, 290));
    const top = () => cards(page).nth(2).evaluate((row) => Math.round(row.getBoundingClientRect().top));
    const before = await top();
    await page.clock.runFor(121_000);
    await page.locator("#new-articles", { hasText: "Show 1 new article" }).waitFor();
    assert.equal(await articles(page), all);
    assert.ok(Math.abs((await top()) - before) <= 1, "what is being read does not move");
    await page.click("#new-articles");
    assert.equal(await articles(page), all + 1);
    await page.check('#rank input[value="newest"]', { force: true });
    assert.equal(await links(page).first().textContent(), "Entirely fresh report from nowhere");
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

  ["without photos, the page draws subjects, and a map only for a story around the world", {}, async (page) => {
    const outside = [];
    page.on("request", (r) => {
      if (new URL(r.url()).origin !== publicBase && r.url().startsWith("http")) outside.push(r.url());
    });
    await page.goto(`${publicBase}/?q=earthquake&timespan=7d`);
    await cards(page).first().waitFor();
    assert.equal(await page.locator(".picture img").count(), 0);
    assert.ok((await page.locator(".picture.drawing").count()) >= 3);
    await openStory(page);
    assert.equal(await page.locator(".map").count(), 0, "most stories have no map");
    // One that was taken up around the world.
    const countries = ["Peru", "Chile", "France", "Japan", "India", "Kenya", "Canada", "Ghana"];
    const articles = countries.map((country, i) => ({ url: `https://o${i}.test/a`, domain: `o${i}.test`, title: "Pact signed by leaders", summary: "", seenAt: Date.now() - (i + 1) * HOUR, image: null, language: "English", country, relevance: 0 }));
    await page.route("**/api/top", (route) => route.fulfill({ json: { hours: 12, fetchedAt: Date.now(), sample: false, stories: [articles] } }));
    await page.goto(publicBase);
    await cards(page).first().waitFor();
    assert.equal(await page.locator(".map").count(), 0, "and lists have none");
    await openStory(page);
    const map = page.locator("#story .map canvas");
    assert.match(await map.getAttribute("aria-label"), /^Map of the outlets reporting this, in 8 countries. First seen in Ghana/);
    const colors = await map.evaluate((canvas) => {
      const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      const found = new Set();
      for (let i = 0; i < data.length; i += 4) found.add(`${data[i]} ${data[i + 1]} ${data[i + 2]}`);
      return found.size;
    });
    assert.ok(colors > 10, "something is drawn on it");
    assert.deepEqual(outside, [], "nothing is loaded from outlets");
  }],

  ["a story has a lasting page, which works without scripts and has a picture to share", {}, async (page) => {
    await page.goto(`${publicBase}/`);
    await openStory(page);
    await page.waitForURL(/\/story\/\w+/);
    const [address, title] = [page.url(), await storyTitle(page)];
    // Leaving and coming back.
    await page.click("#back");
    await cards(page).first().waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
    // Opened from the link, the story is there at once, and the list after it.
    await page.goto(address);
    await page.locator("#story-title").waitFor();
    assert.equal(await storyTitle(page), title);
    await page.click("#next-story");
    await page.waitForFunction((old) => document.querySelector("#story-title")?.textContent !== old, title);
    await page.goBack();

    const html = await (await page.request.get(address)).text();
    assert.ok(html.includes(`<link rel="canonical" href="${address}">`));
    const image = /property="og:image" content="([^"]+)"/.exec(html)[1];
    const png = await page.request.get(image);
    assert.equal(png.headers()["content-type"], "image/png");
    const body = await png.body();
    assert.deepEqual([body.readUInt32BE(16), body.readUInt32BE(20)], [1200, 630]);
    assert.match(await (await page.request.get(`${publicBase}/sitemap.xml`)).text(), /<loc>[^<]+\/story\//);
    assert.equal((await page.request.get(`${publicBase}/story/gone`)).status(), 404);
    const plain = await browser.newContext({ javaScriptEnabled: false });
    const still = await plain.newPage();
    await still.goto(address);
    assert.equal(await still.locator("#story-title").textContent(), title);
    assert.ok((await still.locator("#story .report").count()) > 0);
    await plain.close();
  }],

  ["each day has a page, and there are feeds", { viewport: { width: 360, height: 740 } }, async (page) => {
    await page.goto(`${publicBase}/`);
    await cards(page).first().waitFor();
    assert.equal(await page.locator("#home").textContent(), "Example & News");
    assert.match(await page.title(), /Example & News$/);
    await page.click("#days");
    await page.waitForURL(/\/day\/\d{4}-\d\d-\d\d$/);
    assert.match(await page.title(), /^The news of .*Example & News$/);
    assert.ok((await cards(page).count()) > 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "it fits a phone");
    const address = page.url();
    await page.click(".days a[rel=prev]");
    await page.waitForURL((url) => String(url) !== address);
    await page.click(".days a[rel=next]");
    await page.waitForURL(address);
    const title = await links(page).first().textContent();
    await links(page).first().click();
    await page.locator("#story-title").waitFor();
    assert.ok(title.length > 0 && new URL(page.url()).pathname.startsWith("/story/"));
    await page.goto(address);
    await search(page, "earthquake");
    await page.waitForURL(/\?q=earthquake/);
    await cards(page).first().waitFor();

    assert.equal((await page.request.get(`${publicBase}/day/2001-01-01`)).status(), 404);
    assert.equal((await page.request.get(`${publicBase}/day.html`)).status(), 404);
    for (const path of ["/feed.xml", "/daily.xml"]) {
      const text = await (await page.request.get(publicBase + path)).text();
      const [items, bad] = await page.evaluate((xml) => {
        const parsed = new DOMParser().parseFromString(xml, "application/xml");
        return [parsed.querySelectorAll("item").length, parsed.querySelectorAll("parsererror").length];
      }, text);
      assert.ok(items > 0 && bad === 0, path);
    }
    const plain = await browser.newContext({ javaScriptEnabled: false });
    const still = await plain.newPage();
    await still.goto(address);
    assert.ok((await still.locator(".story-link").count()) > 0);
    await plain.close();
  }],

  ["pictures can be turned off", {}, async (page) => {
    await page.goto(`${publicBase}/?q=earthquake&timespan=7d`);
    await cards(page).first().waitFor();
    assert.ok((await page.locator(".picture:visible").count()) > 0);
    await page.uncheck("#pictures");
    assert.equal(await page.locator(".picture:visible").count(), 0);
    await page.reload();
    await openStory(page);
    assert.equal(await page.locator(".picture:visible").count(), 0);
  }],

  ["a public site shortens texts, says whom to ask, and removes what is listed", {}, async (page) => {
    await page.goto(`${publicBase}/?q=earthquake&timespan=7d`);
    assert.equal(await page.locator("footer a[href^=mailto]").textContent(), "remove@example.com");
    const get = async (path) => (await page.request.get(publicBase + path)).json();
    const before = (await get("/api/news?q=earthquake&timespan=7d&wait=1")).articles;
    assert.ok(before.every((a) => a.image === null && a.summary.length <= 150));
    assert.match(await (await page.request.get(`${publicBase}/licenses.txt`)).text(), /SIL OPEN FONT LICENSE/i);
    const [first] = before;
    const other = before.find((a) => a.domain !== first.domain);
    await writeFile(removed, `${first.domain}\n${other.url} # asked for by mail\n`);
    const end = Date.now() + 12_000;
    let after = before;
    while (after.length === before.length && Date.now() < end) {
      await page.waitForTimeout(500);
      after = (await get("/api/news?q=earthquake&timespan=7d&wait=1")).articles;
    }
    assert.ok(after.length < before.length && after.length > 0);
    assert.ok(after.every((a) => a.domain !== first.domain && a.url !== other.url));
    const top = (await get("/api/top")).stories.flat();
    assert.ok(top.every((a) => a.domain !== first.domain && a.url !== other.url));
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
    assert.deepEqual(await (await get("/api/topics?s=q%3Da%26since%3D0")).json(), { topics: [null] });
    assert.equal((await get("/api/top?section=business")).status(), 200);
    assert.equal((await get("/api/top?section=gossip")).status(), 400);
    assert.equal((await get("/api/news?q=a&timespan=9y")).status(), 400);
    assert.equal((await get("/api/news?q=a&country=Atlantis")).status(), 400);
    assert.equal((await get("/..%2f..%2fpackage.json")).status(), 404);
    assert.equal((await page.request.post(`${base}/api/news`)).status(), 405);
  }],
];

checks.push(...workflows({ open, openStory, cards, articles, links, places, stories, base }));
// Every page draws a globe, so only a few run at once.
const selected = checks.filter(([name]) => name.includes(process.env.TEST_PATTERN ?? ""));
const queue = selected.values();
try {
  assert.ok(selected.length, "TEST_PATTERN did not match any browser checks");
  await Promise.all(
    Array.from({ length: Math.min(4, availableParallelism(), selected.length) }, async () => {
      for (const [name, options, run] of queue) await check(name, options, run);
    }),
  );
} finally {
  await browser.close().catch(() => undefined);
  server.kill();
  publicServer.kill();
  await rm(folder, { recursive: true, force: true });
}
console.log(failed === 0 ? `All ${selected.length} browser checks passed` : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
