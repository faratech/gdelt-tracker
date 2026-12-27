import { escaped } from "./html.ts";
import { idOf } from "./links.ts";
import { accessLabel, basisOf, opening, paragraphsOf, reportPath, sections, type NewsReport, type ReportParagraph, type ReportSource } from "./reports.ts";

/** A single renderer for the static article and the in-app reader.
 * All dynamic text is escaped and only publisher URLs can leave the site. */
const date = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit",
});
export const stamp = (at: number): string =>
  `<time datetime="${new Date(at).toISOString()}">${date.format(at)} UTC</time>`;

function urlOf(source: ReportSource): string {
  const url = new URL(source.url);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || idOf(source.url) !== source.id) {
    throw new Error("Invalid source link");
  }
  return escaped(url.href);
}

function link(s: ReportSource, content: string, label: string, citation = false): string {
  return `<a href="${urlOf(s)}" rel="noopener noreferrer" target="_blank"${citation ? ' itemprop="citation"' : ""} title="${escaped(s.title)}" aria-label="${escaped(label)}">${content}</a>`;
}

export function readingTime(report: NewsReport): string {
  const words = [...(report.summary ? [report.summary] : []), ...paragraphsOf(report)].reduce((n, p) => n + p.text.split(/\s+/u).length, 0);
  return `${Math.max(1, Math.ceil(words / 220))} min read`;
}

function bibliography(report: NewsReport, dialog: boolean): string {
  const rows = report.sources.map((s, i) => {
    const heading = `<span class="publisher">${escaped(s.domain)} <span aria-hidden="true">↗</span></span>`;
    const title = `<span class="original" dir="auto">${escaped(s.title)}</span>`;
    const access = escaped(accessLabel[s.access]);
    return `<li><span class="source-order" aria-hidden="true">${i + 1}</span><div>
      ${link(s, heading + title, `${i + 1}. ${s.domain}. ${s.title}`, true)}
      <small>${access}${s.publishedAt ? ` · ${stamp(s.publishedAt)}` : ""}</small>
    </div></li>`;
  }).join("");
  return `<aside class="bibliography"${dialog ? "" : ' id="sources"'} aria-label="Original reporting"><h2>Sources</h2>
    <ol>${rows}</ol><p>AI wrote and reviewed this article using the reporting linked above. It can make mistakes.</p>
    <a class="method-link" href="/reports#method">How we write and update articles</a></aside>`;
}

function historyOf(report: NewsReport): string {
  if (!report.updates.length) return "";
  const updates = report.updates.map((entry) => {
    const links = entry.sources.map((s) => link(s, escaped(s.domain), `${s.domain} — ${s.title}`)).join(" ");
    const earlier = entry.earlierSources?.map((s) => link(s, escaped(s.domain), `${s.domain} — ${s.title}`)).join(" ");
    const prior = earlier ? `<div class="citations">Earlier edition · ${earlier}</div>` : "";
    return `<li>${stamp(entry.at)}<p>${escaped(entry.text)}</p><div class="citations">${links}</div>${prior}</li>`;
  }).join("");
  return `<section class="revision-log" id="updates"><h2>What changed</h2><ol>${updates}</ol></section>`;
}

export function reportMarkup(report: NewsReport, dialog = false): string {
  if (report.id !== null && !/^[0-9a-z]{1,12}$/u.test(report.id)) throw new Error("Invalid story ID");
  if (!Number.isInteger(report.version) || report.version < 1 || !report.sources.length) throw new Error("Invalid edition");
  const titleTag = dialog ? "h3" : "h1";
  const headingTag = dialog ? "h4" : "h2";
  const { summary, happened } = opening(report);
  const references = (p: ReportParagraph) => {
    const refs = [...new Set(p.sources)].map((id) => {
      const i = report.sources.findIndex((s) => s.id === id);
      const source = report.sources[i];
      if (!source) throw new Error("Unknown citation");
      return link(source, String(i + 1), `Source ${i + 1}, ${source.domain}`);
    });
    if (!refs.length) throw new Error("Missing attribution");
    return `<span class="citations inline-refs">${refs.join("")}</span>`;
  };
  const paragraph = (p: ReportParagraph, intro = false) =>
    `<p${intro ? ' class="report-deck" itemprop="description"' : ""}>${escaped(p.text)} ${references(p)}</p>`;
  const place = report.location ? `<span class="event-place"><span class="visually-hidden">Location </span><span itemprop="contentLocation">${escaped(report.location.text)}</span> ${references(report.location)}</span>` : "";
  const copy = (Object.keys(sections) as (keyof typeof sections)[]).map((key) => {
    const body = key === "happened" ? happened : report[key];
    if (!body?.length) return "";
    return `<section class="story-section"><${headingTag}>${sections[key]}</${headingTag}>${body.map((p) => paragraph(p)).join("")}</section>`;
  }).join("");
  const basis = basisOf(report.sources);
  const attribution = dialog ? basis : `<a class="source-jump" href="#sources">${basis} ↓</a>`;
  const updated = report.version > 1;
  const dateLine = `${updated ? "Updated" : "Published"} ${stamp(report.updatedAt)}`;
  const changes = report.updates.some((u) => u.correction) ? "Correction and updates" : "What changed";
  const edition = updated && report.updates.length ? `<a href="${dialog && report.id ? reportPath(report) : ""}#updates" class="update-link">Edition ${report.version} · ${changes} ↓</a>` : "";
  const action = dialog && report.id ? `<a class="open-report" href="${reportPath(report)}">Open full page <span aria-hidden="true">↗</span></a>` : "";
  const previous = updated ? `<p>First published ${stamp(report.publishedAt)}</p>` : "";
  const checked = report.checkedAt > report.updatedAt ? `<p>Last checked for updates ${stamp(report.checkedAt)}</p>` : "";
  return `<article class="news-report" data-report="${report.id ?? ""}" data-updated="${new Date(report.updatedAt).getTime()}" itemscope itemtype="https://schema.org/NewsArticle">
    <meta itemprop="datePublished" content="${new Date(report.publishedAt).toISOString()}">
    <meta itemprop="dateModified" content="${new Date(report.updatedAt).toISOString()}">
    <div class="report-top">
      <div class="report-kicker"><span>${report.id ? "AI report" : "AI report · Your selection"}</span> ${place} ${edition} ${action}</div>
      <${titleTag} class="report-title" itemprop="headline">${escaped(report.headline)}</${titleTag}>
      ${paragraph(summary, true)}
      <div class="report-meta"><span>${dateLine}</span><span>${attribution}</span><span>${readingTime(report)}</span></div>
    </div>
    <div class="report-layout">
      <div class="report-body"><div itemprop="articleBody">${copy}</div>${historyOf(report)}<div class="report-dates">${previous}${checked}</div></div>
      ${bibliography(report, dialog)}
    </div>
  </article>`;
}
