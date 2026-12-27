import { escaped } from "../../shared/html.ts";
import { readingTime, reportMarkup, stamp } from "../../shared/reportMarkup.ts";
import { basisOf, reportPath, type NewsReport } from "../../shared/reports.ts";
import { SECTIONS, sectionsOf } from "../../shared/sections.ts";
import { illustrationFor, themeFor, type Illustration } from "../../shared/themes.ts";
import type { DeskCoverage } from "../../shared/types.ts";
import type { Site } from "../site.ts";
import { meta } from "../storyPage.ts";

const about = "Read AI-written news articles with links to the original reporting, the stakes and what to watch next.";
const method = `<section id="method" class="desk-method">
  <h2>How the news desk works</h2>
  <div><p>We group headlines from GDELT by story, look for public articles from different publishers and filter out repeat copies. It skips pages it cannot access and does not sign in or bypass paywalls.</p>
  <p>Free models on OpenRouter write each article from the available reporting. Source labels distinguish full articles from selected passages, excerpts and headlines. The numbers after a paragraph link to its sources. A single source can be wrong, and AI can misread even several accounts.</p>
  <p>We check top stories and section leads automatically as coverage arrives. We give more weight to new reporting from different outlets and less to repeated headlines. We hold articles that lack readable sources or fail review. Substantive developments appear in the same article with a dated note and links. Rechecking alone does not change the publication time.</p>
  <p>Publishers can set rules for <b>GDELTTracker</b> in robots.txt. We also check for restrictions on snippets and AI input.</p></div>
</section>`;

function index(reports: NewsReport[], coverage?: DeskCoverage): string {
  const recent = new Map<Illustration, number>();
  const main = coverage?.published ?? 0;
  const picks = coverage?.picks;
  const highlighted = picks?.published ?? 0;
  const rows = reports.map((r, i) => {
    const section = sectionsOf(r.sources).find((s) => s !== "world") ?? "world";
    const subject = themeFor(r.headline) ?? { label: SECTIONS[section], pictures: [section] };
    const art = i < 7 ? illustrationFor(subject, recent, i) : null;
    const picture = art ? `<div class="desk-art editorial ${i ? "small " : ""}art-${art}" role="img" aria-label="AI-generated editorial illustration">${i ? "" : '<span>Illustration</span>'}</div>` : "";
    const label = r.version > 1 ? "Updated" : subject.label;
    const href = reportPath(r);
    const lead = r.happened[0]!.text;
    const excerpt = lead.length > 305 ? lead.slice(0, 305).replace(/\s+\S*$/u, "") + "…" : lead;
    const divider = i === 0 ? "" : i === main && highlighted ? '<h2 class="desk-more">Across the sections</h2>'
      : i === main + highlighted ? '<h2 class="desk-more">More coverage</h2>' : "";
    return `${divider}<article class="desk-entry${i ? "" : " desk-lead"}">
      ${picture}<div>
        <div class="story-stamp"><span>${escaped(label)}</span> ${stamp(r.updatedAt)}</div>
        <h2><a href="${href}">${escaped(r.headline)}</a></h2>
        <p>${escaped(excerpt)}</p>
        <div class="entry-info">${basisOf(r.sources)} · ${readingTime(r)}</div>
      </div>
    </article>`;
  }).join("");
  const progress = coverage?.top ? `<div class="desk-coverage" data-latest="${Math.max(coverage.latest, picks?.latest ?? 0)}" data-count="${coverage.published}" data-picks="${highlighted}">
    <span>Covering ${coverage.published} of ${coverage.top} top stories${picks ? ` · ${highlighted} of ${picks.total} section picks` : ""}</span>
    <a hidden href="/reports">Show new reports</a></div>` : "";
  return `<div class="desk-title"><h1>News desk</h1><a href="/reports.xml">RSS feed</a></div>
    <div class="desk-intro"><p>AI reports on what happened, why it matters and what’s next. <a href="#method">How it works</a></p>${progress}</div>
    <div class="desk-grid">${rows || '<p class="desk-empty">The first reports are being prepared. <a href="/">Browse today’s coverage</a></p>'}</div>${method}`;
}

function article(report: NewsReport, related: NewsReport[]): string {
  const others = related.filter((r) => r.id !== report.id).slice(0, 3);
  const links = others.map((r) => `<li><a href="${reportPath(r)}">${escaped(r.headline)}</a>${stamp(r.updatedAt)}</li>`).join("");
  const more = links ? `<section class="more-reports"><h2>More from the news desk</h2><ul>${links}</ul></section>` : "";
  return `<nav aria-label="Article" class="desk-nav">
    <a href="/reports"><span aria-hidden="true">←</span> News desk</a>
    <div><a href="/story/${report.id}">Compare coverage</a>
    <button class="plain" type="button" id="share-report" hidden>Share</button></div>
    </nav>
    <div id="revisions" role="status"></div>
    ${reportMarkup(report)}${more}`;
}

export function deskPage(template: string, site: Site, origin: string, recent: NewsReport[], report: NewsReport | null = null, coverage?: DeskCoverage): string {
  const title = escaped(report?.headline ?? "News desk");
  const description = escaped(report?.happened[0]?.text.slice(0, 315) ?? about);
  const path = report ? reportPath(report) : "/reports";
  const url = escaped(origin + path);
  const tags = [
    `<link rel="canonical" href="${url}">`, meta("og:title", title), meta("og:description", description),
    meta("og:type", report ? "article" : "website"), meta("og:site_name", escaped(site.name)), meta("og:url", url),
    meta("og:image", escaped(origin + (report ? `/preview/${report.id}.png` : "/cover.png"))),
    meta("twitter:card", "summary_large_image"),
  ];
  if (report) tags.push(
    `<meta property="article:published_time" content="${new Date(report.publishedAt).toISOString()}">`,
    `<meta property="article:modified_time" content="${new Date(report.updatedAt).toISOString()}">`,
  );
  if (site.name === "GDELT tracker") template = template.replace("</svg>GDELT tracker</a>", '</svg>GDELT<span class="brand-name"> tracker</span></a>');
  return template.replace(/<title>.*?<\/title>/u, () => `<title>${title} · ${escaped(site.name)}</title>`)
    .replace('<meta name="description" content="">', () => meta("description", description))
    .replace("<!-- head -->", () => tags.join("\n  "))
    .replace("<!-- reports -->", () => report ? article(report, recent) : index(recent, coverage));
}

export function reportsFeed(reports: NewsReport[], origin: string, site: Site): string {
  const entries = reports.map((r) => {
    const path = escaped(origin + reportPath(r));
    return `<item><title>${escaped(r.headline)}</title><link>${path}</link><guid>${path}</guid>
<description>${escaped(r.happened[0]!.text)}</description><pubDate>${new Date(r.updatedAt).toUTCString()}</pubDate></item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>${escaped(site.name)} · News desk</title>
<link>${escaped(origin)}/reports</link><description>${about}</description>
${entries.join("\n")}</channel></rss>`;
}
