import { escaped } from "./html.ts";
import { idOf } from "./links.ts";
import { accessLabel, basisOf, reportPath, sections, type NewsReport, type ReportParagraph, type ReportSource } from "./reports.ts";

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

function link(s: ReportSource, content: string, label: string): string {
  return `<a href="${urlOf(s)}" rel="noopener noreferrer" target="_blank" title="${escaped(s.title)}" aria-label="${escaped(label)}">${content}</a>`;
}

export function readingTime(report: NewsReport): string {
  const words = [...report.happened, ...report.matters, ...report.next].reduce((n, p) => n + p.text.split(/\s+/u).length, 0);
  return `${Math.max(1, Math.ceil(words / 220))} min read`;
}

function bibliography(report: NewsReport): string {
  const rows = report.sources.map((s, i) => {
    const heading = `<span class="publisher">${escaped(s.domain)} <span aria-hidden="true">↗</span></span>`;
    const title = `<span class="original" dir="auto">${escaped(s.title)}</span>`;
    const access = escaped(accessLabel[s.access]);
    return `<li><span class="source-order" aria-hidden="true">${i + 1}</span><div>
      ${link(s, heading + title, `${i + 1}. ${s.domain}. ${s.title}`)}
      <small>${access}${s.publishedAt ? ` · ${stamp(s.publishedAt)}` : ""}</small>
    </div></li>`;
  }).join("");
  return `<aside class="bibliography" aria-label="Original reporting"><h2>Sources</h2>
    <ol>${rows}</ol><p>Written with AI using OpenRouter. Check the linked reporting for details and possible errors.</p>
    <a class="method-link" href="/reports#method">How we write and update articles</a></aside>`;
}

function historyOf(report: NewsReport): string {
  if (!report.updates.length) return "";
  const updates = report.updates.map((entry) => {
    const links = entry.sources.map((s) => link(s, escaped(s.domain), `${s.domain} — ${s.title}`)).join(" ");
    return `<li>${stamp(entry.at)}<p>${escaped(entry.text)}</p><div class="citations">${links}</div></li>`;
  }).join("");
  return `<section class="revision-log" id="updates"><h2>What changed</h2><ol>${updates}</ol></section>`;
}

export function reportMarkup(report: NewsReport, dialog = false): string {
  if (report.id !== null && !/^[0-9a-z]{1,12}$/u.test(report.id)) throw new Error("Invalid story ID");
  if (!Number.isInteger(report.version) || report.version < 1 || !report.sources.length) throw new Error("Invalid edition");
  const titleTag = dialog ? "h3" : "h1";
  const headingTag = dialog ? "h4" : "h2";
  const paragraph = (p: ReportParagraph) => {
    const refs = [...new Set(p.sources)].map((id) => {
      const i = report.sources.findIndex((s) => s.id === id);
      const source = report.sources[i];
      if (!source) throw new Error("Unknown citation");
      return link(source, String(i + 1), `Source ${i + 1}, ${source.domain}`);
    });
    if (!refs.length) throw new Error("Missing attribution");
    return `<p>${escaped(p.text)} <span class="citations inline-refs">${refs.join("")}</span></p>`;
  };
  const copy = (Object.keys(sections) as (keyof typeof sections)[]).map((key) =>
    `<section class="story-section"><${headingTag}>${sections[key]}</${headingTag}>${report[key].map(paragraph).join("")}</section>`).join("");
  const updated = report.version > 1;
  const dateLine = `${updated ? "Updated" : "Published"} ${stamp(report.updatedAt)}`;
  const edition = updated && report.updates.length ? `<a href="${dialog && report.id ? reportPath(report) : ""}#updates" class="update-link">Edition ${report.version} · What changed ↓</a>` : "";
  const action = dialog && report.id ? `<a class="open-report" href="${reportPath(report)}">Open full page <span aria-hidden="true">↗</span></a>` : "";
  const previous = updated ? `<p>First published ${stamp(report.publishedAt)}</p>` : "";
  const checked = report.checkedAt > report.updatedAt ? `<p>Last checked for updates ${stamp(report.checkedAt)}</p>` : "";
  return `<article class="news-report" data-report="${report.id ?? ""}" data-updated="${new Date(report.updatedAt).getTime()}">
    <div class="report-top">
      <div class="report-kicker"><span>${report.id ? "AI report" : "AI report · Your selection"}</span> ${edition} ${action}</div>
      <${titleTag} class="report-title">${escaped(report.headline)}</${titleTag}>
      <div class="report-meta"><span>${dateLine}</span><span>${basisOf(report.sources)}</span><span>${readingTime(report)}</span></div>
    </div>
    <div class="report-layout">
      <div class="report-body">${copy}${historyOf(report)}<div class="report-dates">${previous}${checked}</div></div>
      ${bibliography(report)}
    </div>
  </article>`;
}
