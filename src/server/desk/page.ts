import { escaped } from "../../shared/html.ts";
import { readingTime, reportMarkup, stamp } from "../../shared/reportMarkup.ts";
import { basisOf, opening, paragraphsOf, reportPath, type NewsReport } from "../../shared/reports.ts";
import { SECTIONS, type Section } from "../../shared/sections.ts";
import { illustrationFor, themeFor, type Illustration } from "../../shared/themes.ts";
import type { DeskCoverage } from "../../shared/types.ts";
import type { Site } from "../site.ts";
import { meta } from "../storyPage.ts";
import { articleSections, catalogPath, type CatalogFilter, type CatalogPage } from "./catalog.ts";

const about = "Original AI-written news articles with links to the reporting behind each paragraph. Follow the facts, the stakes and what comes next.";
const method = `<section id="method" class="desk-method">
  <h2>How the news desk works</h2>
  <div><p><b>Discovery.</b> We use GDELT’s article lists, embedded metadata, topic tags and <a href="https://blog.gdeltproject.org/using-the-new-web-ngrams-dataset-to-find-relevant-coverage/">Web NGrams</a> to find related coverage. We rank developing stories by factors including recency, the spread of coverage and the arrival of new outlets.</p>
  <p><b>Reporting.</b> Our articles synthesize published reporting. We look for original accounts from different publishers, filter repeated copies and read publicly accessible articles. We skip pages we cannot access and respect paywalls. A match in GDELT helps us find a source. It cannot substantiate a claim on its own.</p>
  <p><b>Writing and review.</b> Free models on OpenRouter write and edit each article. We check dates, amounts, citations and repeated wording. A separate AI review compares the headline, location, summary, every sentence and any update note with the cited reporting. If a claim fails, the reviewer tells the writer exactly what needs fixing and why. We check the entire revised article again before publishing. If it still fails, we withhold it and keep any previous edition available. Automated checks can miss errors in the article or its sources.</p>
  <p><b>Location.</b> The marker identifies the event site or area affected by a decision. We check names against the reporting and use geographic mentions in the GDELT Global Knowledge Graph to help distinguish places. We omit the marker when the location is unclear. The coverage map shows where the publishers are based.</p>
  <p><b>Attribution.</b> The numbered links after the summary and each paragraph take you directly to the reporting we used. We label full articles, selected passages, excerpts and headlines. When we can use only one source, its account may lack independent confirmation. Compare coverage shows the wider set of outlets we found.</p>
  <p><b>Updates.</b> We prioritize top stories and section leads as new reporting arrives. A material development or correction gets a dated note with its sources at the same address. A recheck or a reprint alone does not reset the publication time. A correction keeps the original address and explains the error in the article’s update history.</p>
  <p>Publishers can set rules for <b>GDELTTracker</b> in robots.txt. We also check for restrictions on snippets and AI input.</p></div>
</section>`;

function sectionsNav(filter?: CatalogFilter): string {
  const q = filter?.q;
  const link = (label: string, href: string, current: boolean) =>
    `<a href="${escaped(href)}"${current ? ' aria-current="page"' : ""}>${label}</a>`;
  const items = [
    link("Front page", "/reports", !filter),
    link(q ? "All sections" : "Latest", catalogPath({ q }), !!filter && !filter.section),
    ...(Object.keys(SECTIONS) as Section[]).map((section) =>
      link(SECTIONS[section], catalogPath({ section, q }), section === filter?.section)),
  ];
  return `<nav class="desk-sections" aria-label="Article sections">${items.join("")}</nav>`;
}

function pagination(page?: CatalogPage): string {
  if (!page) return '<nav class="desk-pages" aria-label="Article archive"><a href="/reports?view=latest">Browse all articles →</a></nav>';
  const { older, newer, filter: { section, q, before, after } } = page;
  if (!older && !newer && !before && !after) return "";
  const anchor = (direction: "prev" | "next", label: string, filter: CatalogFilter) =>
    `<a rel="${direction}" href="${escaped(catalogPath({ section, q, ...filter }))}">${label}</a>`;
  return `<nav class="desk-pages" aria-label="Article pages">
    ${newer ? anchor("prev", "← Newer articles", { after: newer }) : ""}
    ${before || after ? `<a href="${escaped(catalogPath({ section, q }))}">Newest</a>` : ""}
    ${older ? anchor("next", "Older articles →", { before: older }) : ""}
  </nav>`;
}

function excerptFor(r: NewsReport, q?: string): string {
  const lead = opening(r).summary.text;
  let excerpt = lead;
  if (q) {
    // A body-only hit should make sense even before the reader clicks.
    const words = q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const lower = lead.toLowerCase();
    const missing = words.filter((term) => !lower.includes(term));
    const passage = missing.length && paragraphsOf(r).find((p) => missing.some((t) => p.text.toLowerCase().includes(t)));
    if (passage) excerpt = passage.text;
  }
  return excerpt.length > 305 ? excerpt.slice(0, 305).replace(/\s+\S*$/u, "") + "…" : excerpt;
}

function index(reports: NewsReport[], coverage?: DeskCoverage, page?: CatalogPage): string {
  const { section: selected, q } = page?.filter ?? {};
  const recent = new Map<Illustration, number>();
  const main = coverage?.published ?? 0;
  const picks = coverage?.picks;
  const highlighted = picks?.published ?? 0;
  const rows = reports.map((r, i) => {
    const section = selected ?? articleSections(r).find((s) => s !== "world") ?? "world";
    const subject = themeFor(r.headline) ?? { label: SECTIONS[section], pictures: [section] };
    const art = i < 7 ? illustrationFor(subject, recent, i) : null;
    const picture = art ? `<div class="desk-art editorial ${i ? "small " : ""}art-${art}" role="img" aria-label="AI-generated editorial illustration">${i ? "" : '<span>Illustration</span>'}</div>` : "";
    const label = r.updates[0]?.correction ? "Corrected" : r.version > 1 ? "Updated" : subject.label;
    const href = reportPath(r);
    const place = r.location ? `<span class="event-place"><span class="visually-hidden">Location </span>${escaped(r.location.text)}</span>` : "";
    const excerpt = excerptFor(r, q);
    const divider = i === 0 ? "" : i === main && highlighted ? '<h2 class="desk-more">Across the sections</h2>'
      : i === main + highlighted ? '<h2 class="desk-more">More coverage</h2>' : "";
    return `${divider}<article class="desk-entry${i ? "" : " desk-lead"}">
      ${picture}<div>
        <div class="story-stamp"><span>${escaped(label)}</span> ${place} ${stamp(r.updatedAt)}</div>
        <h2><a href="${href}">${escaped(r.headline)}</a></h2>
        <p>${escaped(excerpt)}</p>
        <div class="entry-info"><a href="${href}#sources">${basisOf(r.sources)}</a> · ${readingTime(r)}</div>
      </div>
    </article>`;
  }).join("");
  const progress = coverage?.top ? `<div class="desk-coverage" data-latest="${Math.max(coverage.latest, picks?.latest ?? 0)}" data-count="${coverage.published}" data-picks="${highlighted}">
    <span>Covering ${coverage.published} of ${coverage.top} top stories${picks ? ` · ${highlighted} of ${picks.total} section picks` : ""}</span>
    <a hidden href="/reports">Show new reports</a></div>` : "";
  const heading = q ? "Search results" : selected ? SECTIONS[selected] : page ? "Latest articles" : "News desk";
  const rss = selected ? `/reports.xml?section=${selected}` : "/reports.xml";
  const intro = q
    ? `<p>Articles matching <strong>“${escaped(q)}”</strong>${selected ? " in " + SECTIONS[selected] : ""} · <a href="${escaped(catalogPath({ section: selected }))}">Clear search</a></p>
       <a href="/?q=${encodeURIComponent(q)}">Search all GDELT coverage →</a>`
    : page
      ? `<p>Original articles, most recently updated first. <a href="#method">How it works</a></p>${selected ? `<a href="/?section=${selected}">All ${SECTIONS[selected]} coverage →</a>` : ""}`
      : `<p>Original AI reports on what happened, why it matters and what’s next. <a href="#method">How it works</a></p>${progress}`;
  const empty = q ? "No published articles match this search." : page ? "No published articles on this page yet." : "The first reports are being prepared.";
  const browse = page ? '<a href="/reports?view=latest">See the latest articles</a>' : '<a href="/">Browse today’s coverage</a>';
  return `<div class="desk-title"><h1>${heading}</h1><a href="${rss}">${selected ? SECTIONS[selected] + " " : ""}RSS feed</a></div>
    <div class="desk-intro">${intro}</div>${sectionsNav(page?.filter)}
    <div class="desk-grid">${rows || `<p class="desk-empty">${empty} ${browse}</p>`}</div>${pagination(page)}${method}`;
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

/** Text-only readers have no separate location marker. */
function descriptionOf(report: NewsReport): string {
  const lead = opening(report).summary.text;
  const place = report.location?.text;
  return place && !lead.toLowerCase().includes(place.toLowerCase()) ? `Location — ${place}. ${lead}` : lead;
}

export function deskPage(template: string, site: Site, origin: string, recent: NewsReport[], report: NewsReport | null = null, coverage?: DeskCoverage, page?: CatalogPage): string {
  const { q, section, before, after } = page?.filter ?? {};
  const title = escaped(report?.headline ?? (q ? "Search results" : section ? SECTIONS[section] + " news" : page ? "Latest articles" : "News desk"));
  const description = escaped(report ? descriptionOf(report).slice(0, 315) : about);
  const path = report ? reportPath(report) : page && !q ? catalogPath({ section }) : "/reports";
  const url = escaped(origin + path);
  const tags = [
    `<link rel="canonical" href="${url}">`, meta("og:title", title), meta("og:description", description),
    meta("og:type", report ? "article" : "website"), meta("og:site_name", escaped(site.name)), meta("og:url", url),
    meta("og:image", escaped(origin + (report ? `/preview/report-${report.id}.png?v=${report.version}` : "/cover.png"))),
    meta("og:image:width", "1200"), meta("og:image:height", "630"),
    meta("og:image:alt", report ? title : escaped(site.name)), meta("twitter:card", "summary_large_image"),
    ...(site.open && !q && !before && !after ? [] : [meta("robots", "noindex")]),
  ];
  if (report) tags.push(
    `<meta property="article:published_time" content="${new Date(report.publishedAt).toISOString()}">`,
    `<meta property="article:modified_time" content="${new Date(report.updatedAt).toISOString()}">`,
  );
  if (site.name === "GDELT tracker") template = template.replace("</svg>GDELT tracker</a>", '</svg>GDELT<span class="brand-name"> tracker</span></a>');
  if (section) template = template
    .replace('title="News desk" href="/reports.xml"', `title="${SECTIONS[section]} news" href="/reports.xml?section=${section}"`)
    .replace("<!-- search section -->", `<input type="hidden" name="section" value="${section}">`);
  return template.replace(/<title>.*?<\/title>/u, () => `<title>${title} · ${escaped(site.name)}</title>`)
    .replace('<meta name="description" content="">', () => meta("description", description))
    .replace('placeholder="Search our articles" value=""', () => `placeholder="Search our articles" value="${escaped(q ?? "")}"`)
    .replace("<!-- head -->", () => tags.join("\n  "))
    .replace("<!-- reports -->", () => report ? article(report, recent) : index(recent, coverage, page));
}

export function reportsFeed(reports: NewsReport[], origin: string, site: Site, section?: Section): string {
  const entries = reports.map((r) => {
    const path = escaped(origin + reportPath(r));
    return `<item><title>${escaped(r.headline)}</title><link>${path}</link><guid>${path}</guid>
<description>${escaped(descriptionOf(r))}</description><pubDate>${new Date(r.updatedAt).toUTCString()}</pubDate></item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>${escaped(site.name)} · ${section ? SECTIONS[section] + " news" : "News desk"}</title>
<link>${escaped(origin + (section ? catalogPath({ section }) : "/reports"))}</link><description>${about}</description>
${entries.join("\n")}</channel></rss>`;
}
