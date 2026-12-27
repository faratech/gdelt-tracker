import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { idOf } from "../src/shared/links.ts";
import { sampleReport } from "./deskFixtures.ts";

const DAY = 86_400_000;
const when = (time) => new Date(time).toISOString().slice(0, 10);
const press = (page, key) => page.keyboard.press(key);

function article(id, extra = {}) {
  const domain = `source${id}.example`;
  return { title: `Flood waters reach New York district ${id}`, country: "France", language: "English",
    image: null, summary: "", seenAt: Date.now() - 1000 * id, domain, url: `https://${domain}/article`, relevance: 1, ...extra };
}
function news(articles, extra = {}) {
  return { query: { q: "earthquake", timespan: "7d", country: null }, fetchedAt: Date.now(), sample: false, capped: false, translates: false,
    pending: false, coveredFrom: null, stale: false, articles, ...extra };
}
async function download(page, selector) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.click(selector)]);
  assert.match(file.suggestedFilename(), /\.html$/);
  const html = await readFile(await file.path(), "utf8");
  const standalone = await page.context().newPage();
  try {
    await standalone.setContent(html);
    assert.equal(await standalone.evaluate(() => document.styleSheets.length), 1);
    return await standalone.evaluate(() => ({
      embedded: document.querySelectorAll("script,img,iframe,link,object").length,
      text: document.body.textContent,
      view: document.querySelector("small a")?.href,
      urls: [...document.querySelectorAll("ol a")].map((a) => a.href),
    }));
  } finally {
    await standalone.close();
  }
}

export function workflows({ open, openStory, cards, articles, links, places, stories, base }) {
  return [
    ["an invalid archive link can be edited without fetching an unrelated rolling search", {}, async (page) => {
      let requested = 0;
      page.on("request", (r) => { if (new URL(r.url()).pathname === "/api/news") requested++; });
      await page.goto(base + "/?q=earthquake&from=2026-02-30&to=2026-03-01");
      await page.getByText("That search did not work").waitFor();
      assert.equal(requested, 0);
      assert.ok(await page.locator("#save").isDisabled());
      await page.locator("#notice button", { hasText: "Edit search" }).click();
      assert.equal(await page.inputValue("#required"), "earthquake");
      await page.click("#builder .solid");
      await cards(page).first().waitFor();
      assert.ok(requested > 0 && await page.locator("#save").isEnabled());
    }],

    ["advanced date, domain and language selections survive links and saving", {}, async (page) => {
      await open(page);
      const reports = (await (await page.request.get(base + "/api/news?q=earthquake&timespan=7d")).json()).articles;
      const source = reports.find((a) => /\bearthquake\b/i.test(a.title) && a.language && a.country && a.domain.includes(".") && a.seenAt > Date.now() - 5 * DAY);
      await page.click("#advanced");
      assert.equal(await page.inputValue("#required"), "earthquake");
      await page.fill("#domain", "https://bad.example/path");
      await page.click("#builder .solid");
      await page.locator("#builder-error").waitFor();
      await page.fill("#domain", source.domain.toUpperCase());
      await page.fill("#source-language", source.language);
      await page.fill("#source-country", source.country);
      await page.selectOption("#search-period", "custom");
      const date = when(source.seenAt);
      await page.fill("#from", date);
      await page.fill("#to", date);
      await page.click("#builder .solid");
      await page.locator("#query-info").waitFor();
      await cards(page).first().waitFor();
      const url = page.url();
      assert.equal(new URL(url).searchParams.get("from"), date);
      assert.equal(new URL(url).searchParams.get("language"), source.language);
      assert.equal(new URL(url).searchParams.get("country"), source.country);
      assert.equal(await page.locator("#timespan").isVisible(), false, "rolling timespans hidden on fixed dates");
      await page.click("#save");
      await page.reload();
      await cards(page).first().waitFor();
      assert.equal(await page.locator("#save").getAttribute("aria-pressed"), "true");
      await page.click("#watchlist");
      await page.getByText("Fixed dates", { exact: true }).waitFor();
      assert.equal(await page.locator(".watches select").count(), 0);
      await page.click(".watch-link");
      await cards(page).first().waitFor();
      assert.equal(page.url(), url);
      await page.click("#query-info");
      assert.equal(await page.inputValue("#to"), date);
      await page.click("#builder [type=reset]");
      await page.locator("#from").waitFor({ state: "hidden" });
    }],

    ["old saved searches retain preferences and new alert thresholds survive reload", {}, async (page) => {
      await page.addInitScript(() => {
        if (!localStorage.getItem("saved")) localStorage.setItem("saved", JSON.stringify([["q=Turkey&timespan=24h", 1]]));
      });
      await page.route("**/api/counts?*", (r) => r.fulfill({ json: { counts: new URL(r.request().url()).searchParams.getAll("s").map(() => 4) } }));
      await open(page);
      await page.click("#watchlist");
      await page.locator(".watch-count", { hasText: "4 new" }).waitFor();
      assert.equal(await page.inputValue(".watches select"), "0");
      assert.equal(await page.locator("#alerts").isVisible(), false);
      await page.selectOption(".watches select", "3");
      assert.equal(await page.locator("#alerts").textContent(), "1");
      await page.reload();
      await page.locator("#alerts").waitFor();
      await page.click("#watchlist");
      assert.equal(await page.inputValue(".watches select"), "3");
      await page.selectOption(".watches select", "5");
      assert.equal(await page.locator("#alerts").isVisible(), false);
      await page.fill("#watch-term", "New York");
      await press(page, "Enter");
      assert.equal(await page.locator(".watches .watch-link").count(), 2);
      await page.getByRole("button", { name: "Remove New York from watchlist" }).click();
      assert.equal(await page.locator(".watches .watch-link").count(), 1);
    }],

    ["hidden outlets stay local and are excluded from saved articles, topic previews and alerts", {}, async (page) => {
      const visible = article(1, { title: "The city reopens the main road" });
      const hidden = article(2, { title: "The main road is closed", domain: "paper.hidden.example" });
      await page.addInitScript(({ hidden, visible }) => {
        localStorage.setItem("saved", JSON.stringify([["q=road&timespan=24h", 1, 3]]));
        localStorage.setItem("outlets", JSON.stringify([["hidden.example", "hide"]]));
        localStorage.setItem("stories", JSON.stringify([[hidden, visible]]));
      }, { hidden, visible });
      const requests = [];
      await page.route(/\/api\/(counts|topics)\?/, (route) => {
        const url = new URL(route.request().url());
        requests.push(url);
        const details = url.searchParams.has("byPublisher") ?
          { byPublisher: [[[hidden.domain, 4], [visible.domain, 1]]] } : {};
        const stories = [{ articles: [hidden, visible], publishers: [hidden.domain, visible.domain],
          outlets: 2, countries: 1, newest: visible.seenAt }];
        return route.fulfill({ json: url.pathname === "/api/counts" ?
          { counts: [5], ...details } : { topics: [{ fresh: 5, stories }], ...details } });
      });
      await open(page, "/");
      await page.locator(".topic", { hasText: "1 new" }).waitFor();
      assert.equal(await page.textContent(".topic-story"), visible.title);
      assert.ok(!(await page.locator("#alerts").isVisible()));
      await page.click("#watchlist");
      await page.locator(".watch-count", { hasText: "1 new" }).waitFor();
      await press(page, "Escape");
      await page.locator('#tabs a[href*="saved"]').click();
      await links(page).filter({ hasText: visible.title }).waitFor();
      await openStory(page);
      assert.equal(await page.getAttribute("#read", "href"), visible.url);
      assert.match(await page.textContent("#story .facts"), /1 outlet\b/);
      assert.ok(!(await page.textContent("#story")).includes(hidden.title));
      assert.ok(requests.every((url) => url.searchParams.has("byPublisher") && !url.href.includes("hidden.example")));
      await page.click("#outlets");
      await page.click("#outlets-list li button");
      await press(page, "Escape");
      await page.locator(".reports .report", { hasText: hidden.title }).waitFor();
      assert.equal(await page.locator(".reports .report").count(), 2);
      await page.locator("#alerts").waitFor();
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.stories)[0].length), 2);
    }],

    ["hiding the only saved outlet leaves a reversible choice and keyboard focus", {}, async (page) => {
      const source = article(6);
      await page.addInitScript((a) => {
        delete HTMLElement.prototype.showPopover;
        delete HTMLElement.prototype.hidePopover;
        localStorage.setItem("stories", JSON.stringify([[a]]));
      }, source);
      await open(page, "/?section=saved");
      await press(page, "j");
      await press(page, "Enter");
      const menu = page.locator("#story [data-outlet]");
      await menu.focus();
      await press(page, "Enter");
      await page.getByRole("menuitem", { name: "Prefer " + source.domain }).waitFor();
      await press(page, "Escape");
      assert.ok(await menu.evaluate((el) => el === document.activeElement));
      await press(page, "Enter");
      await press(page, "ArrowDown");
      await press(page, "Enter");
      await page.getByText("Saved stories are hidden", { exact: true }).waitFor();
      await page.waitForURL((url) => !url.searchParams.has("story"));
      await page.getByRole("button", { name: "Review outlets" }).click();
      await page.click("#outlets-list li button");
      await press(page, "Escape");
      await links(page).filter({ hasText: source.title }).waitFor();
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.stories).length), 1);
    }],

    ["dashboard compares sources, remembers customization and downloads the filtered reports", { colorScheme: "dark" }, async (page) => {
      await open(page);
      const count = await articles(page);
      await page.click("#analytics");
      assert.equal(Number(await page.locator(".totals dd").first().textContent()), count);
      const active = page.locator('#widget-trend button[aria-pressed="true"]');
      await active.focus();
      await press(page, "Home");
      const first = await active.getAttribute("aria-label");
      await press(page, "ArrowRight");
      assert.notEqual(await active.getAttribute("aria-label"), first);
      await page.selectOption("#compare-kind", "domain");
      await page.selectOption("#compare-0", { index: 1 });
      assert.notEqual(await page.inputValue("#compare-0"), await page.inputValue("#compare-1"));
      assert.equal(await page.locator(".compare-result a").count(), 2);
      await page.click(".widgets summary");
      await page.locator(".widget-options label", { hasText: "Languages" }).locator("input").uncheck();
      assert.equal(await page.locator("#widget-languages").isVisible(), false);
      await press(page, "Escape");
      await page.reload();
      await cards(page).first().waitFor();
      const net = await page.locator("#country option").nth(1).getAttribute("value");
      await page.selectOption("#country", net);
      const filtered = await articles(page);
      assert.ok(filtered > 0 && filtered < count);
      await page.click("#analytics");
      assert.equal(await page.locator("#widget-languages").isVisible(), false);
      const report = await download(page, "#report");
      assert.equal(report.urls.length, filtered);
      assert.equal(report.embedded, 0);
      assert.ok(report.text.includes(net) && report.text.includes("Sample data"));
      await press(page, "Escape");
      await openStory(page);
      await page.click("#story-analysis");
      assert.ok(Number(await page.locator(".totals dd").first().textContent()) <= filtered);
    }],

    ["native sharing requires a tap and sends only the cleaned link", {}, async (page) => {
      await page.addInitScript(() => {
        window.shares = [];
        Object.defineProperty(navigator, "share", { value: async (data) => { window.shares.push(data); } });
        Object.defineProperty(navigator, "canShare", { value: () => true });
      });
      await open(page, "/?q=earthquake&timespan=7d&ref=private#device");
      await page.click("#share");
      assert.equal(await page.evaluate(() => window.shares.length), 0);
      await page.click("#share-device");
      const sent = await page.evaluate(() => window.shares);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].url, base + "/?q=earthquake&timespan=7d");
      assert.ok(sent[0].title.includes("earthquake"));
      assert.equal(await page.isVisible("#share-dialog"), false);
    }],

    ["research reports preserve literal source text with no active embeds", {}, async (page) => {
      const title = '<img src="https://a.example/track"> News in City';
      const source = article(1, { title });
      await page.route("**/api/news*", (r) => r.fulfill({ json: news([source]) }));
      await open(page, "/?q=earthquake&timespan=7d&ref=private#local");
      await page.click("#share");
      const shared = base + "/?q=earthquake&timespan=7d";
      assert.equal(await page.inputValue("#share-link"), shared);
      const report = await download(page, "#export-report");
      assert.equal(report.view, shared);
      assert.deepEqual(report.urls, [source.url]);
      assert.ok(report.text.includes(title));
      assert.equal(report.embedded, 0);
    }],

    ["map projection and a keyboard-selected time range update and reset", {}, async (page) => {
      await open(page);
      await page.click("#flat");
      assert.match(await page.getAttribute("#globe", "aria-label"), /^World map/);
      await page.reload();
      await cards(page).first().waitFor();
      assert.equal(await page.getAttribute("#flat", "aria-pressed"), "true");
      const total = await articles(page);
      await page.click("#range-time");
      const start = page.getByRole("slider", { name: "Start time" });
      await start.focus();
      await press(page, "End");
      await page.getByRole("button", { name: "Apply range" }).click();
      assert.ok((await articles(page)) < total);
      await page.click("#range-time");
      await page.getByRole("button", { name: "Full period" }).click();
      assert.equal(await articles(page), total);
      await page.click("#sphere");
      assert.match(await page.getAttribute("#globe", "aria-label"), /^Globe/);
    }],

    ["keyboard Back restores the same story without narrowing the map", {}, async (page) => {
      await open(page);
      const before = await places(page);
      await press(page, "j");
      await press(page, "Enter");
      await page.locator("#story-title").waitFor();
      assert.equal(await page.locator("#briefing-dialog").isVisible(), false);
      assert.equal(await page.getByRole("button", { name: "AI summary" }).count(), 0);
      await press(page, "Escape");
      await cards(page).first().waitFor();
      await page.waitForTimeout(350);
      assert.equal(await places(page), before);
      assert.ok(await links(page).first().evaluate((el) => document.activeElement === el));
    }],

    ["an interrupted summary translation retries and a final line with no newline is read", {}, async (page) => {
      const a = article(1, { language: "French", title: "Paris annonce la fermeture du pont", summary: "Fermeture du pont à Paris après les fortes pluies de la nuit." });
      let attempts = 0;
      await page.route("**/api/news*", (route) => route.fulfill({ json: news([a], { translates: true }) }));
      await page.route("**/api/translations*", (route) => {
        if (!new URL(route.request().url()).searchParams.has("url")) return route.fulfill({ body: "" });
        attempts++;
        if (attempts === 1) return route.fulfill({ status: 503, body: "" });
        if (attempts === 2) return route.fulfill({ body: "[]\n" });
        return route.fulfill({ body: JSON.stringify([{ url: a.url, text: "Bridge closed after heavy rain." }]) });
      });
      await open(page);
      for (let i = 0; i < 2; i++) {
        const completed = page.waitForResponse((r) => r.url().includes("/api/translations") && r.url().includes("&url="));
        await openStory(page);
        assert.equal((await completed).status(), i === 0 ? 503 : 200);
        // Allow fetch and the stream reader to settle before reopening.
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await page.click("#back");
        await cards(page).first().waitFor();
      }
      await openStory(page);
      await page.locator(".intro", { hasText: "Bridge closed" }).waitFor();
      assert.equal(attempts, 3);
    }],

    ["translated headlines can group together while keeping their originals", {}, async (page) => {
      await page.addInitScript(() => {
        // These methods are absent in some browsers supported by the client build.
        delete AbortSignal.any;
        delete Array.prototype.toSorted;
        delete URLSearchParams.prototype.size;
      });
      const en = article(1), fr = article(2, { language: "French", title: "Inondation des rues du centre" });
      await page.route("**/api/news*", (route) => route.fulfill({ json: news([en, fr], { translates: true }) }));
      await page.route("**/api/translations*", (route) => route.fulfill({ body: JSON.stringify([{ url: fr.url, text: en.title }]) }));
      await open(page);
      await page.locator(".story .meta", { hasText: "Translated from French" }).waitFor();
      assert.equal(await stories(page), 2);
      await page.check("#group-languages");
      assert.equal(await stories(page), 1);
      assert.equal(await articles(page), 2);
      await page.uncheck("#english");
      assert.equal(await stories(page), 2);
      await links(page).filter({ hasText: fr.title }).waitFor();
    }],

    ["rapid growth requires distinct publishers and a repeated name can be tracked", {}, async (page) => {
      const reports = ["France", "Japan", "Belgium", "Canada"].map((country, i) => article(i, { country }));
      await page.route("**/api/news*", (route) => route.fulfill({ json: news(reports) }));
      await open(page);
      await page.locator(".story .breaking").first().waitFor();
      await page.click("#analytics");
      await page.locator(".surges li", { hasText: "4 new publishers" }).waitFor();
      await page.getByRole("button", { name: "Track New York", exact: true }).click();
      await press(page, "Escape");
      await page.click("#watchlist");
      await page.locator(".watch-link", { hasText: '"New York"' }).waitFor();
    }],

    ["offline reading shows saved reports, honors hidden outlets and caches no reader queries", { viewport: { width: 390, height: 810 } }, async (page) => {
      const shown = article(1, { title: "New York ferry returns to service", summary: "A new ferry launched this morning in New York." });
      const hidden = article(2, { title: "Hidden source article" });
      await open(page);
      const manifest = await (await page.request.get(base + "/manifest.webmanifest")).json();
      assert.equal(manifest.start_url, "/");
      assert.equal(manifest.display, "standalone");
      assert.equal(manifest.icons.length, 2);
      for (const icon of manifest.icons) {
        const png = await page.request.get(base + icon.src);
        assert.equal(png.headers()["content-type"], "image/png");
        assert.equal((await png.body()).readUInt32BE(16), Number.parseInt(icon.sizes, 10));
      }
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      const urls = await page.evaluate(async ([shown, hidden]) => {
        localStorage.setItem("stories", JSON.stringify([[shown, hidden]]));
        localStorage.setItem("outlets", JSON.stringify([[hidden.domain, "hide"]]));
        const name = (await caches.keys()).find((n) => n.startsWith("gdelt-offline-"));
        return (await (await caches.open(name)).keys()).map((r) => r.url);
      }, [shown, hidden]);
      assert.ok(urls.some((u) => u.endsWith("/offline.html")));
      assert.ok(urls.every((u) => !u.includes("/api/") && !u.includes("?") && !u.includes("/story/")));
      await page.context().setOffline(true);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator("#saved-list h3").waitFor();
      assert.equal(await page.locator("#saved-list h3").textContent(), shown.title);
      await page.locator("#saved-list summary").click();
      assert.equal(await page.locator("#saved-list section a").getAttribute("href"), shown.url);
      assert.ok(!(await page.textContent("body")).includes(hidden.domain));
      assert.match(await page.locator("#saved-list").textContent(), /ferry launched/);
      await page.context().setOffline(false);
      await page.click("#retry");
      await cards(page).first().waitFor();
    }],

    ["the AI briefing follows the reader's ranked list and opens a story", { viewport: { width: 390, height: 820 } }, async (page) => {
      const samples = [
        "Major earthquake hits central coast", "Aviation officials reopen main airport",
        "Court rules on a landmark case", "Parliament agrees on budget legislation",
        "Championship team signs football star", "Researchers study deep ocean currents",
      ].map((title, i) => article(i + 1, { title, summary: `Reporting from source group number ${i + 1} is available.` }));
      let calls = 0;
      await page.route("**/api/status", (route) => route.fulfill({ json: { summaries: true, localSummaries: true, mode: "sample", retentionDays: 7 } }));
      await page.route("**/api/top", (route) => route.fulfill({ json: { stories: samples.map((s) => [s]), hours: 12, sample: true, fetchedAt: Date.now() } }));
      await page.route("**/api/summary?*", (route) => {
        const sources = new URL(route.request().url()).searchParams.getAll("source");
        const text = samples[calls++].summary;
        return route.fulfill({ json: { points: [{ text, sources, kind: "excerpt" }] } });
      });
      await open(page, "/");
      await page.selectOption("#sort-mobile", "newest");
      const titles = await links(page).allTextContents();
      assert.equal(calls, 0);
      await page.click("#digest");
      await page.locator("#digest-list .citations a").nth(4).waitFor();
      assert.deepEqual(await page.locator("#digest-list h3").allTextContents(), titles.slice(0, 5));
      assert.equal(calls, 5);
      await page.locator("#digest-list h3 a").nth(1).click();
      await page.locator("#story-title").waitFor();
      assert.equal(await page.locator("#story-title").textContent(), titles[1]);
      assert.equal(await page.locator("#digest-dialog").isVisible(), false);
    }],

    ["a lone headline offers the original report without spending a free request", {}, async (page) => {
      let calls = 0;
      const a = article(1);
      await page.route("**/api/status", (route) => route.fulfill({ json: { summaries: true, openRouterSummaries: true, mode: "sample" } }));
      await page.route("**/api/news*", (route) => route.fulfill({ json: news([a]) }));
      await page.route("**/api/summary?*", (route) => { calls++; return route.abort(); });
      await open(page);
      await page.locator(".story .summarize").first().click();
      await page.locator(".brief-status a").waitFor();
      assert.equal(await page.locator(".brief-status a").getAttribute("href"), a.url);
      assert.match(await page.locator(".brief-status").textContent(), /Only a headline/);
      assert.equal(await page.getByRole("button", { name: "Retry summary" }).isVisible(), false);
      assert.equal(calls, 0);
    }],

    ["published AI reports appear on unfiltered cards, respect hidden outlets and fit a narrow phone", { viewport: { width: 320, height: 720 } }, async (page) => {
      const domain = "internationalnewspaperforaverysmallregionalcommunity.example";
      const group = [
        article(1, { summary: "Flood waters in New York have delayed trains and closed roads throughout the district." }),
        article(2, { domain, url: "https://" + domain + "/today", summary: "The harbour authority has suspended local ferry crossings." }),
      ];
      const key = idOf(group[1].url);
      const preview = { id: "river12", slug: "original-link", headline: "A new headline", lead: "The river has risen <b>above the quay</b>.", version: 2, sourceCount: 2, updatedAt: Date.now() };
      let calls = 0;
      await page.route("**/api/status", (route) => route.fulfill({ json: { newsDesk: true, summaries: true, openRouterSummaries: true, mode: "sample" } }));
      await page.route("**/api/top", (route) => route.fulfill({ json: {
        stories: [group], hours: 12, sample: true, fetchedAt: Date.now(), previews: { [key]: preview },
      } }));
      await page.route("**/api/report?*", (route) => { calls++; return route.abort(); });
      await open(page, "/");
      const link = page.locator(".story .report-link");
      await link.click({ trial: true });
      assert.equal(await link.getAttribute("href"), "/reports/river12/original-link");
      assert.equal(await link.textContent(), preview.headline);
      assert.equal(await links(page).textContent(), preview.headline);
      assert.equal(await page.locator(".story .desk-summary").textContent(), preview.lead);
      assert.equal(await page.locator(".story .desk-summary b").count(), 0);
      assert.equal(await page.locator(".story .source-link").textContent(), "2 sources");
      assert.equal(await page.locator(".story .source-link").getAttribute("href"), "/reports/river12/original-link#sources");
      assert.equal(await page.locator(".story .summarize").count(), 0);
      await page.locator(".story .star").click();
      assert.doesNotMatch(await page.evaluate(() => localStorage.getItem("stories")), /above the quay/);
      assert.match(await page.locator(".story .compare-link").getAttribute("href"), /^\/story\/river12\//);
      await page.locator(".story .compare-link").click();
      await page.locator(".accounts .site").waitFor();
      assert.equal(await page.locator(".desk-return").getAttribute("href"), "/reports/river12/original-link");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.evaluate(() => localStorage.setItem("outlets", JSON.stringify([["another.example", "hide"]])));
      await open(page, "/");
      await page.locator(".story .summarize").waitFor();
      assert.equal(await link.count(), 0);
      assert.equal(await page.locator(".story-summary").textContent(), group[0].summary);
      assert.equal(calls, 0);
    }],

    ["comparison links keep working after the original article leaves coverage", {}, async (page) => {
      const current = article(3);
      const path = "/story/earlier1/old-story";
      const preview = { id: "earlier1", headline: "Crews restore rail service after a flood", lead: "Trains have returned.", sourceCount: 2, version: 1, updatedAt: Date.now() };
      await page.route("**/api/status", (route) => route.fulfill({ json: { newsDesk: true, mode: "sample" } }));
      await page.route("**/api/story?*", (route) => route.fulfill({ json: { path, articles: [current], preview } }));
      await page.route("**/story/earlier1/**", async (route) => {
        const root = await page.request.get(base + "/");
        await route.fulfill({ response: root });
      });
      await page.goto(base + path);
      await page.locator("#story-title").waitFor();
      assert.equal(await page.locator("#story-title").textContent(), current.title);
      assert.equal(new URL(page.url()).pathname, path);
      await page.locator(".desk-return").waitFor();
      assert.equal(await page.locator(".desk-return").textContent(), "Read the AI report →" + preview.headline);
    }],

    ["live updates arrive without moving the front page, merge repeated notices and refresh on request", { viewport: { width: 1360, height: 950 } }, async (page) => {
      const fetchedAt = Date.now();
      const stories = Array.from({ length: 14 }, (_, i) => [article(i + 10, { seenAt: fetchedAt - 3_600_000 - i })]);
      let edition = { stories, hours: 12, fetchedAt, sample: false, live: "one" };
      let fetches = 0;
      await page.route("**/api/top", (route) => {
        fetches++;
        return route.fulfill({ json: edition });
      });
      await page.route("**/api/status", (route) => route.fulfill({ json: { newsDesk: true, mode: "sample" } }));
      await page.addInitScript(() => {
        window.EventSource = class {
          constructor(url) { this.url = url; window.stream = this; }
          close() { this.closed = true; }
        };
      });
      const notify = (data) => page.evaluate((data) => window.stream.onmessage({ data }), data);
      await open(page, "/");
      assert.equal(await page.evaluate(() => window.stream.url), "/api/top/live");
      const headlines = page.locator("#live-headlines");
      await headlines.waitFor();
      assert.ok((await headlines.boundingBox()).x > (await page.locator("#main").boundingBox()).width);
      await notify("one");
      await page.evaluate(() => window.scrollTo(0, 650));
      const place = await page.evaluate(() => window.scrollY);
      const first = await links(page).first().textContent();
      const newStory = article(1, { title: "Riverside schools reopen after flood", seenAt: fetchedAt + 9 });
      const additional = article(2, { title: "Council confirms rail lines have reopened", seenAt: fetchedAt - 900_000 });
      const priorKey = idOf(stories[0][0].url);
      edition = { ...edition, stories: [[newStory], [additional, ...stories[0]], ...stories.slice(1)], live: "two", fetchedAt: fetchedAt + 10 };
      await notify("two");
      await headlines.getByText(newStory.title).waitFor();
      assert.equal(fetches, 2, "the initial stream event matching the edition made no request");
      assert.equal(await page.evaluate(() => window.scrollY), place);
      assert.equal(await links(page).first().textContent(), first);
      assert.equal(await headlines.locator(".incoming").count(), 2);
      assert.match(await headlines.getByText(additional.title).locator("..").getAttribute("href"), new RegExp("^/story/" + priorKey));
      assert.equal(await headlines.getByText("1 report added").count(), 1);
      assert.equal(await headlines.getByText(additional.domain, { exact: true }).count(), 1);
      const preview = { id: "river12", version: 2, updatedAt: fetchedAt + 12, headline: "Revised ferry schedule <em>today</em>", sourceCount: 3, lead: "New times." };
      edition = { ...edition, live: "three", previews: { [idOf(stories[1][0].url)]: preview } };
      await notify("two");
      await notify("three");
      await headlines.getByText(preview.headline).waitFor();
      assert.equal(fetches, 3);
      assert.equal(await headlines.locator(".incoming").count(), 3);
      assert.equal(await headlines.locator("em").count(), 0);
      assert.match(await headlines.locator("a").first().getAttribute("href"), /^\/reports\/river12\//);
      assert.equal(await page.evaluate(() => window.scrollY), place);
      await page.click("#show-updates");
      assert.equal(await page.locator("#all-updates li").count(), 15);
      const reports = page.locator("#all-updates li").filter({ hasText: additional.title });
      assert.deepEqual(await reports.locator("time").evaluateAll((times) => times.map((t) => t.dateTime)),
        [new Date(fetchedAt + 10).toISOString(), new Date(additional.seenAt).toISOString()]);
      assert.match(await page.locator("#apply-updates").textContent(), /3 updates/);
      const link = page.locator("#all-updates a").filter({ hasText: newStory.title });
      const path = await link.getAttribute("href");
      await page.route("**/api/story?*", (route) => route.fulfill({ json: { path, articles: [newStory] } }));
      await link.click();
      await page.locator("#story-title").waitFor();
      assert.equal(await page.locator("#story-title").textContent(), newStory.title);
      assert.equal(await page.locator("#updates-dialog").isVisible(), false);
      await page.goBack();
      await headlines.waitFor();
      await page.waitForFunction((y) => Math.abs(scrollY - y) < 3, place);
      assert.equal(await headlines.locator(".incoming").count(), 3);
      await page.click("#show-updates");
      await page.click("#apply-updates");
      await page.locator("#updates-dialog").waitFor({ state: "hidden" });
      assert.equal(await page.locator("#new-articles").isVisible(), false);
      assert.equal(await headlines.locator(".incoming").count(), 0);
      assert.equal(await links(page).first().textContent(), newStory.title);
      assert.equal(await page.evaluate(() => window.scrollY), 0);
      await page.click("#view-countries");
      await page.locator("body.globe-full #places").waitFor();
      assert.equal(await headlines.isVisible(), false);
      await page.click("#expand");
      await headlines.waitFor();
    }],

    ["live updates reconnect after a short absence and keep mobile navigation and hidden outlets intact", { viewport: { width: 360, height: 760 }, hasTouch: true }, async (page) => {
      const before = article(1);
      const fetchedAt = Date.now();
      let edition = { stories: [[before]], hours: 12, fetchedAt, sample: false, live: "start" };
      await page.route("**/api/top", (route) => route.fulfill({ json: edition }));
      await page.addInitScript(() => {
        localStorage.setItem("outlets", JSON.stringify([["hidden.example", "hide"]]));
        window.streams = [];
        window.EventSource = class {
          constructor() { streams.push(this); }
          close() { this.closed = true; }
        };
        window.visible = (value) => {
          Object.defineProperty(document, "hidden", { configurable: true, value: !value });
          document.dispatchEvent(new Event("visibilitychange"));
        };
      });
      await open(page, "/");
      assert.equal(await page.locator("#live-latest").textContent(), before.title);
      await page.evaluate(() => visible(false));
      assert.equal(await page.evaluate(() => streams[0].closed), true);
      const fresh = article(0, { title: "New flood warnings" });
      const hidden = article(30, { domain: "hidden.example", title: "Do not show this headline", seenAt: fetchedAt + 10 });
      edition = { ...edition, live: "back", fetchedAt: fetchedAt + 100, stories: [[hidden], [fresh], [before]] };
      await page.evaluate(() => {
        visible(true);
        streams.at(-1).onmessage({ data: "back" });
      });
      await page.locator("#new-articles").waitFor();
      await page.tap("#show-updates");
      await page.locator("#all-updates").getByText(fresh.title).waitFor();
      assert.equal(await page.locator("#all-updates li").count(), 2);
      assert.equal(await page.getByText(hidden.title).count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
      await press(page, "Escape");
      await page.tap("#new-articles");
      await page.locator("#live-latest").getByText(fresh.title).waitFor();
      await page.tap("#tabs a[href*='section=saved']");
      await page.locator("#live-updates").waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => streams.length === 2 && streams[1].closed), true);
    }],

    ["live updates coalesce a burst during a request and fall back to polling after a dropped connection", {}, async (page) => {
      await page.clock.install();
      const start = Date.now();
      const first = { stories: [[article(1)]], fetchedAt: start, sample: false, live: "one", hours: 12 };
      let edition = first;
      let fetches = 0;
      const pause = Promise.withResolvers();
      await page.route("**/api/top", async (route) => {
        const json = edition;
        if (++fetches === 2) await pause.promise;
        return route.fulfill({ json });
      });
      await page.addInitScript(() => {
        window.EventSource = class {
          constructor() { window.stream = this; }
          close() {}
        };
      });
      await open(page, "/");
      const second = article(2, { seenAt: start + 5 });
      edition = { ...first, stories: [[second], ...first.stories], fetchedAt: start + 5, live: "two" };
      const request = page.waitForRequest("**/api/top");
      await page.evaluate(() => stream.onmessage({ data: "two" }));
      await request;
      await page.evaluate(() => {
        for (const data of ["three", "four", "four"]) stream.onmessage({ data });
      });
      const latest = article(3, { seenAt: start + 10 });
      edition = { ...first, stories: [[latest], [second], ...first.stories], fetchedAt: start + 10, live: "four" };
      pause.resolve();
      await page.locator("#live-headlines").getByText(latest.title).waitFor();
      assert.equal(fetches, 3, "one follow-up request for the entire burst");
      const final = article(4, { seenAt: start + 15 });
      edition = { ...edition, stories: [[final], ...edition.stories], fetchedAt: start + 15, live: "five" };
      await page.evaluate(() => stream.onerror());
      await page.clock.fastForward(121_000);
      await page.locator("#live-headlines").getByText(final.title).waitFor();
      assert.equal(fetches, 4);
      assert.equal(await links(page).first().textContent(), first.stories[0][0].title);
    }],

    ["a report arriving between archive refreshes waits for the reader and respects country filters", {}, async (page) => {
      await page.clock.install();
      const fetchedAt = Date.now();
      const a = article(1, { summary: "New York crews responded overnight as the flood spread." });
      const b = article(2, { country: "Canada" });
      const preview = { id: "river12", headline: "A new headline", lead: "Ferries are returning to service.", version: 1 };
      let published = false;
      await page.route("**/api/status", (route) => route.fulfill({ json: { newsDesk: true, summaries: true, openRouterSummaries: true, mode: "sample" } }));
      await page.route("**/api/top", (route) => route.fulfill({ json: {
        stories: [[a, b]], hours: 12, sample: true, fetchedAt, previews: published ? { [idOf(b.url)]: preview } : {},
      } }));
      await open(page, "/");
      await page.locator(".story .summarize").waitFor();
      published = true;
      await page.clock.fastForward(121_000);
      const notice = page.locator("#new-articles");
      await notice.waitFor();
      await page.locator("#live-headlines").getByText("New AI report", { exact: true }).waitFor();
      assert.equal(await notice.getAttribute("aria-label"), "Refresh top stories with 1 update");
      const link = page.locator(".story .report-link");
      assert.equal(await link.count(), 0);
      await notice.click();
      await link.waitFor();
      assert.equal(await page.locator(".story .source-link").textContent(), "Sources");
      await page.click("#filters-toggle");
      await page.selectOption("#country", "France");
      await link.waitFor({ state: "detached" });
      assert.equal(await page.locator(".story-summary").textContent(), a.summary);
    }],

    ["the news desk reader links paragraphs, escapes text and offers new editions without changing scroll position", { viewport: { width: 390, height: 820 } }, async (page) => {
      const report = sampleReport("river12");
      report.version = 2;
      report.updates = [{ at: report.updatedAt, text: "A new departure was announced.", sources: [report.sources[0]] }];
      report.happened[0].text += " <img src=x onerror=alert(1)>";
      const group = report.sources.map((a, i) => article(i, a)).sort((a, b) => b.seenAt - a.seenAt);
      const calls = [];
      await page.route("**/api/status", (route) => route.fulfill({ json: { summaries: true, openRouterSummaries: true, newsDesk: true, mode: "sample" } }));
      await page.route("**/api/top", (route) => route.fulfill({ json: { stories: [group], storyIds: { [idOf(group.at(-1).url)]: report.id }, hours: 12, sample: true, fetchedAt: Date.now() } }));
      await page.route("**/api/report?*", (route) => {
        const request = route.request();
        const url = new URL(request.url());
        calls.push(request.method());
        assert.equal(url.searchParams.get("story"), report.id);
        assert.equal(request.headers().authorization, undefined);
        if (request.method() === "GET") {
          assert.equal(url.searchParams.get("since"), String(report.updatedAt));
          if (calls.length === 4) return; // Simulate one stalled passive read.
          const updates = calls.length > 4 ? [
            { correction: true, at: report.updatedAt + 1, text: "Correction. The inspection was on Friday.", sources: report.sources },
          ] : report.updates;
          return route.fulfill({ json: { report: { ...report, updates, updatedAt: report.updatedAt + 1, version: 3 } } });
        }
        assert.equal(request.headers()["x-gdelt-request"], "summary");
        assert.equal(request.postData(), null);
        assert.deepEqual(Array.from(url.searchParams.keys()), ["story"]);
        return route.fulfill({ json: { report } });
      });
      await open(page, "/");
      assert.equal(await page.locator("#news-desk").getAttribute("href"), "/reports");
      const dialog = page.locator("#briefing-dialog");
      await page.locator(".story .summarize").first().click();
      await dialog.locator(".news-report").waitFor();
      assert.deepEqual(calls, ["POST"]);
      assert.equal(await dialog.locator(".report-title").textContent(), report.headline);
      assert.deepEqual(await dialog.locator(".story-section h4").allTextContents(), ["What happened", "Why it matters", "What’s next"]);
      assert.equal(await dialog.locator(".story-section img, .report-deck img").count(), 0);
      assert.match(await dialog.locator(".report-deck").textContent(), /<img src=x/);
      assert.doesNotMatch(await dialog.locator(".story-section").first().textContent(), /<img src=x/);
      assert.equal(await dialog.locator(".inline-refs a").first().getAttribute("href"), report.sources[0].url);
      assert.match(await dialog.locator(".open-report").getAttribute("href"), /^\/reports\/river12\//);
      assert.equal(await dialog.locator(".bibliography li").count(), 2);
      assert.equal(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
      const address = page.url();
      const jump = dialog.locator(".update-link");
      assert.match(await jump.getAttribute("href"), /^\/reports\/river12\/[^#]+#updates$/);
      await jump.click();
      assert.equal(page.url(), address);
      assert.equal(await page.evaluate(() => document.activeElement.id), "updates");
      assert.equal(await dialog.locator("#updates .citations a").getAttribute("href"), report.sources[0].url);
      await dialog.evaluate((el) => { el.scrollTop = 310; document.dispatchEvent(new Event("visibilitychange")); });
      await dialog.getByText("Read the new edition", { exact: false }).waitFor();
      assert.ok(await dialog.evaluate((el) => el.scrollTop > 250));
      assert.deepEqual(calls, ["POST", "GET"]);
      await press(page, "Escape");
      await dialog.waitFor({ state: "hidden" });
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      assert.deepEqual(calls, ["POST", "GET"]);

      await page.locator(".story .summarize").first().click();
      await dialog.locator(".news-report").waitFor();
      const timeout = page.waitForEvent("requestfailed", {
        predicate: (request) => request.url().includes("/api/report?") && request.method() === "GET",
      });
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await timeout;
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await dialog.getByText("Read the corrected edition", { exact: false }).waitFor();
      assert.match(await dialog.locator(".revision-notice").textContent(), /A correction is available/);
      assert.deepEqual(calls, ["POST", "GET", "POST", "GET", "GET"]);
    }],

    ["a search keeps its source selection private and labels the brief when full text is unavailable", {}, async (page) => {
      const a = article(1, { title: "Ferry service suspended", summary: "All boats will remain in port until Friday." });
      const id = idOf(a.url);
      let detailed = 0;
      await page.route("**/api/status", (route) => route.fulfill({ json: { summaries: true, openRouterSummaries: true, newsDesk: true, mode: "sample" } }));
      await page.route("**/api/news*", (route) => route.fulfill({ json: news([a]) }));
      await page.route("**/api/report?*", (route) => {
        const params = new URL(route.request().url()).searchParams;
        assert.equal(params.get("selection"), "1");
        assert.equal(params.get("story"), null);
        assert.deepEqual(params.getAll("source"), [id]);
        detailed++;
        if (detailed === 3) return route.fulfill({ json: { report: null, withheld: true } });
        if (detailed === 2) return route.fulfill({ status: 502, contentType: "text/html", body: "<title>Bad gateway</title>" });
        return route.fulfill({ json: { report: null } });
      });
      await page.route("**/api/summary?*", (route) => route.fulfill({ json: {
        reviewed: [id], points: [{ text: "The operator has halted ferry trips through Thursday.", sources: [id] }],
      } }));
      await open(page, "/?q=earthquake");
      await page.locator("#article-search").waitFor();
      assert.equal(await page.locator("#article-search").getAttribute("href"), "/reports?q=earthquake");
      await page.locator(".story .summarize").first().click();
      await page.locator(".brief-points .citations a").waitFor();
      assert.match(await page.locator(".brief-basis").textContent(), /Short brief.*No readable article text/);
      assert.equal(await page.locator(".news-report").count(), 0);
      assert.equal(await page.locator(".brief-points .citations a").getAttribute("href"), a.url);
      await press(page, "Escape");
      await page.locator(".story .summarize").first().click();
      await page.locator(".brief-points .citations a").waitFor();
      assert.match(await page.locator(".brief-basis").textContent(), /Short brief.*checked article/);
      await press(page, "Escape");
      await page.locator(".story .summarize").first().click();
      await page.locator(".brief-points .citations a").waitFor();
      assert.match(await page.locator(".brief-basis").textContent(), /Short brief.*checked article/);
      assert.equal(detailed, 3);
    }],

    ["OpenRouter summarizes in one click and attributes new wording to the reviewed reports", { viewport: { width: 390, height: 820 } }, async (page) => {
      const a = article(1, { title: "Ferry service suspended", summary: "All boats will remain in port until Friday." });
      const b = article(2, { title: "Court sets a new hearing date", summary: "The next hearing will take place on Thursday." });
      const result = "Ferry passengers will have to wait until Friday for crossings to resume.";
      let calls = 0;
      const requested = [];
      await page.route("**/api/status", (route) => route.fulfill({ json: { summaries: true, openRouterSummaries: true, mode: "sample", retentionDays: 7 } }));
      await page.route("**/api/top", (route) => route.fulfill({ json: { stories: [[a], [b]], hours: 12, sample: true, fetchedAt: Date.now() } }));
      await page.route("**/api/summary?*", (route) => {
        calls++;
        const request = route.request();
        assert.equal(request.method(), "POST");
        assert.equal(request.headers().authorization, undefined);
        assert.equal(request.postData(), null);
        const sources = new URL(request.url()).searchParams.getAll("source");
        requested.push(sources);
        if (calls === 3) return route.fulfill({ status: 503, json: { error: { code: "upstream_busy", message: "Try again." } } });
        return route.fulfill({ json: { reviewed: sources, points: [{ text: result, sources }] } });
      });
      await open(page, "/");
      await page.selectOption("#sort-mobile", "newest");
      await page.locator(".story .summarize").first().waitFor();
      assert.equal(calls, 0);
      await page.locator(".story .summarize").first().click();
      await page.locator(".brief-points .citations a").first().waitFor();
      assert.equal(calls, 1);
      assert.equal(await page.locator(".brief-points li > p").textContent(), result);
      assert.equal(await page.locator(".brief-points a").getAttribute("href"), a.url);
      assert.equal(await page.locator("#briefing-content h3").isVisible(), false);
      assert.equal(await page.locator("#briefing-content details").evaluate((el) => el.open), false);
      assert.match(await page.locator("#briefing-content .brief-note").textContent(), /OpenRouter/);
      await press(page, "Escape");
      await page.click("#digest");
      await page.locator("#digest-list .citations a").first().waitFor();
      await page.getByRole("button", { name: "Retry summary" }).click();
      await page.locator("#digest-list .citations a").nth(1).waitFor();
      assert.match(await page.locator("#digest-status").textContent(), /2 reports.*OpenRouter/);
      assert.equal(calls, 4);
      assert.deepEqual(requested[3], requested[2]);
    }],

    ["local AI is reader initiated and rejects words missing from the displayed report", {}, async (page) => {
      const a = article(1, { summary: "The city closed three river crossings on Friday." });
      let calls = 0;
      await page.route("**/api/status", (route) => route.fulfill({ json: { summaries: true, localSummaries: true, mode: "sample", retentionDays: 7 } }));
      await page.route("**/api/news*", (route) => route.fulfill({ json: news([a]) }));
      await page.route("**/api/summary?*", (route) => {
        assert.equal(route.request().method(), "POST");
        const sources = new URL(route.request().url()).searchParams.getAll("source");
        const text = ++calls === 1 ? "The city closed six crossings." : a.summary;
        return route.fulfill({ json: { points: [{ text, kind: "excerpt", sources }] } });
      });
      await open(page);
      await page.locator(".story .summarize").first().waitFor();
      assert.equal(calls, 0);
      await page.locator(".story .summarize").first().click();
      await page.getByRole("button", { name: "Retry summary" }).waitFor();
      assert.equal(await page.locator(".brief-points li").count(), 0);
      assert.equal(calls, 1);
      await page.getByRole("button", { name: "Retry summary" }).click();
      await page.locator(".citations a").waitFor();
      assert.equal(await page.getAttribute(".citations a", "href"), a.url);
      assert.equal(await page.locator(".brief-points li > p").textContent(), a.summary);
      assert.equal(calls, 2);
    }],

    ["requested AI briefings link only to displayed sources and render suggestions as text", {}, async (page) => {
      let calls = 0;
      const a = article(1);
      await page.route("**/api/status", (route) => route.fulfill({ json: { summaries: true, mode: "sample", retentionDays: 7 } }));
      await page.route("**/api/news*", (route) => route.fulfill({ json: news([a]) }));
      await page.route("**/api/summary?*", (route) => {
        const ids = new URL(route.request().url()).searchParams.getAll("source");
        calls++;
        return route.fulfill({ json: { points: [{ text: "A <b>claim</b>.", sources: calls === 1 ? ["not-shown"] : ids }] } });
      });
      await open(page);
      await openStory(page);
      await page.getByRole("button", { name: "AI summary" }).click();
      assert.equal(calls, 0, "no automatic inference");
      await page.getByRole("button", { name: "Generate summary" }).click();
      await page.getByText("Could not load a summary with sources.", { exact: false }).waitFor();
      assert.equal(await page.locator(".citations a").count(), 0);
      await page.getByRole("button", { name: "Retry summary" }).click();
      await page.locator(".citations a").waitFor();
      assert.equal(await page.getAttribute(".citations a", "href"), a.url);
      assert.equal(await page.locator(".brief-points b").count(), 0);
      assert.equal(calls, 2);
    }],

    ["a corrected report at the same URL loses its outdated translation after refresh", {}, async (page) => {
      await page.clock.install();
      const original = article(1, { language: "French", title: "Le pont fermera lundi" });
      const revised = { ...original, title: "Le pont restera ouvert lundi" };
      let updated = false;
      await page.route("**/api/news*", (route) => {
        updated = new URL(route.request().url()).searchParams.has("quick");
        return route.fulfill({ json: news([updated ? revised : original], { translates: true }) });
      });
      const title = "The bridge will close on Monday";
      await page.route("**/api/translations*", (route) => route.fulfill({
        body: JSON.stringify(updated ? [] : [{ url: original.url, text: title }]),
      }));
      await open(page);
      await links(page).filter({ hasText: title }).waitFor();
      await page.clock.fastForward(121_000);
      const update = page.locator("#new-articles", { hasText: "Show updated articles" });
      await update.waitFor();
      assert.equal(await links(page).first().textContent(), title, "the current reading position is preserved until accepted");
      await update.click();
      await links(page).filter({ hasText: revised.title }).waitFor();
      await openStory(page);
      assert.equal(await page.textContent("#story-title"), revised.title);
    }],

    ...[200, 204].map((status) => [`an expiring result is removed after a live check (HTTP ${status})`, {}, async (page) => {
      await page.clock.install();
      const recent = article(3);
      const expiring = article(9, { seenAt: Date.now() - 7 * DAY + 30_000 });
      await page.route("**/api/news*", (route) => {
        const quick = new URL(route.request().url()).searchParams.has("quick");
        return route.fulfill(quick && status === 204 ? { status } : { json: news([recent, expiring]) });
      });
      await open(page);
      assert.equal(await articles(page), 2);
      await page.clock.runFor(121_000);
      await page.locator("#new-articles", { hasText: "Update results" }).click();
      assert.equal(await articles(page), 1);
      await page.clock.runFor(121_000);
      assert.equal(await page.locator("#new-articles").isVisible(), false);
    }]),

    ["phone, tablet and compact desktop keep filters, dialogs and navigation reachable", { hasTouch: true }, async (page) => {
      await open(page);
      for (const width of [320, 375, 768, 901, 1024]) {
        await page.setViewportSize({ width, height: 740 });
        await page.waitForFunction(() => document.fonts.status === "loaded");
        const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll("dialog[open]")].every((el) => el.scrollWidth <= el.clientWidth + 1));
        assert.ok(await fits(), `${width} results fit`);
        if (width <= 900) {
          await page.click("#phone-filters");
          await page.locator("#filters-dialog #country").waitFor();
          assert.ok(await fits(), `${width} filters fit`);
          await page.click("#edit-search");
          await page.locator("#advanced-dialog").waitFor();
          assert.ok(await fits(), `${width} advanced search fits`);
          await press(page, "Escape");
        } else {
          await page.click("#filters-toggle");
          assert.equal(await page.locator("#filters").isVisible(), false);
          await page.click("#filters-toggle");
        }
        await page.click("#analytics");
        assert.ok(await fits(), `${width} analytics fits`);
        assert.ok(await page.locator("#analysis-content").evaluate((panel) => {
          const head = document.querySelector("#analysis-dialog .dialog-head");
          const initial = head.getBoundingClientRect();
          panel.querySelector("#widget-compare").scrollIntoView({ block: "center" });
          return panel.scrollTop > 0 && initial.bottom <= panel.getBoundingClientRect().top
            && head.getBoundingClientRect().top === initial.top && panel.scrollWidth <= panel.clientWidth + 1;
        }), `${width} charts scroll clear of heading`);
        await press(page, "Escape");
      }
    }],
  ];
}
