import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deskPage, reportsFeed } from "../src/server/desk/page.ts";
import { previewOf } from "../src/server/preview.ts";
import { siteFrom } from "../src/server/site.ts";
import { storyPage } from "../src/server/storyPage.ts";
import { reportMarkup } from "../src/shared/reportMarkup.ts";
import { opening, reportPath, type ReportPreview } from "../src/shared/reports.ts";
import { article, sampleReport } from "./deskFixtures.ts";

const site = siteFrom({});
const origin = "https://paper.test";
const html = '<title>News</title><meta name="description" content=""><!-- head --><!-- reports -->';
const summary = "The harbour’s regular ferry is back in service. Island commuters no longer need a detour to the other terminal.";

describe("original publication", () => {
  it("carries one cited summary from the article to the board, feed and social metadata", () => {
    const r = sampleReport();
    r.summary = { text: summary, sources: [r.sources[1]!.id] };
    const page = deskPage(html, site, origin, [], r);
    const body = reportMarkup(r);
    assert.equal(body.split(summary).length, 2);
    assert.ok(body.indexOf(summary) < body.indexOf("What happened"));
    assert.ok(body.includes(r.happened[0]!.text));
    assert.match(body, /itemtype="https:\/\/schema.org\/NewsArticle"/u);
    assert.match(body, /itemprop="description".+aria-label="Source 2, outlet2.example"/u);
    assert.match(body, /href="#sources"/u);
    assert.match(body, /id="sources"/u);
    assert.equal(body.match(/itemprop="citation"/gu)?.length, r.sources.length);
    for (const source of r.sources) assert.ok(body.includes(`href="${source.url}"`));
    assert.ok(page.includes(`name="description" content="${summary}"`));
    assert.ok(page.includes(`/preview/report-${r.id}.png?v=1`));
    assert.ok(deskPage(html, site, origin, [r]).includes(`<p>${summary}</p>`));
    assert.ok(reportsFeed([r], origin, site).includes(`<description>${summary}</description>`));
    r.summary.sources = ["unknown"];
    assert.throws(() => reportMarkup(r), /Unknown citation/);
  });

  it("keeps old editions intact, including long leads, without repeating a sentence", () => {
    const r = sampleReport();
    assert.equal(opening(r).summary.text, r.happened[0]!.text);
    const first = r.happened[0]!.text;
    const old = first + " " + r.matters[0]!.text;
    r.happened[0]!.text = old;
    const { summary, happened } = opening(r);
    assert.equal(summary.text + " " + happened[0]!.text, old);
    assert.deepEqual(happened[0]!.sources, summary.sources);
    assert.equal(reportMarkup(r).split(summary.text).length, 2);
    assert.equal(r.happened[0]!.text, old);
  });

  it("preserves publisher attribution on comparison pages and uses our own headline in article images", () => {
    const r = sampleReport();
    const preview: ReportPreview = {
      headline: "Island ferry reopens", lead: summary, id: r.id!, sourceCount: 2, version: 1, updatedAt: r.updatedAt,
    };
    const articles = [article(1), article(2)];
    const page = storyPage("<!-- story --><!-- /story -->", { path: "/story/harbour", id: preview.id, articles }, site, origin, preview);
    assert.ok(page.includes(`href="${reportPath(preview)}"`));
    assert.ok(page.includes(articles[0]!.title));
    for (const group of [articles, []]) {
      const svg = previewOf(group, { countries: [], coasts: [], borders: [] }, site.name, preview);
      assert.ok(svg.includes(preview.headline));
      assert.ok(!svg.includes("Ferry service resumes"));
      assert.ok(svg.includes("2 cited sources"));
    }
  });
});
