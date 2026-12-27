// The page of one story as the server sends it: with a title and a picture for
// whoever shares the link, and the story in it for search engines and for
// browsers without scripts. The page's own script then takes over.
import type { IncomingMessage } from "node:http";
import { accounts, bestAccount } from "../shared/accounts.ts";
import { reportPath, type NewsReport, type ReportPreview } from "../shared/reports.ts";
import { storyPath } from "../shared/links.ts";
import { toStory } from "../shared/stories.ts";
import type { Article, StoryResponse } from "../shared/types.ts";
import type { Listed } from "./pages.ts";
import { escaped, type Removals, type Site } from "./site.ts";

/** The address of a story. It drops the headline if the report that it came from was removed. */
export const pathOf = ({ id, named }: Listed, removals: Removals): string => storyPath(id, removals.has(named) ? "" : named.title);

/** Where the site is on the web, as far as is known. */
export function originOf(req: IncomingMessage, site: Site, trustProxy: boolean): string {
  if (site.address) return site.address;
  const { host = "" } = req.headers;
  const known = /^[\w.-]+(:\d+)?$|^\[[\da-f:]+\](:\d+)?$/i.test(host) ? host : "localhost";
  return `${trustProxy && req.headers["x-forwarded-proto"] === "https" ? "https" : "http"}://${known}`;
}

/** @param content Text that is escaped already. */
export const meta = (name: string, content: string): string => `<meta ${name.startsWith("og:") ? "property" : "name"}="${name}" content="${content}">`;

const siteName = (domain: string): string => domain.replace(/^www\d?\./, "");
/** Accounts and reports given before the script takes over. */
const [ACCOUNTS, REPORTS] = [8, 40];
const DESCRIPTION = 200;

export function storyPage(html: string, page: { path: string; id: string; articles: Article[] }, site: Site, origin: string, preview?: ReportPreview): string {
  const { path, id, articles } = page;
  const story = toStory(articles);
  const { lead, outlets, countries } = story;
  const best = bestAccount(story);
  const title = escaped(lead.title);
  const extent = `${outlets} ${outlets === 1 ? "outlet" : "outlets"}${countries > 1 ? ` in ${countries} countries` : ""}`;
  const about = best ? best.summary : `Compare how ${extent} ${outlets === 1 ? "reports" : "report"} this story.`;
  const description = escaped(about.length > DESCRIPTION ? `${about.slice(0, DESCRIPTION - 1)}…` : about);
  const address = escaped(origin + path);
  const head = [
    `<link rel="canonical" href="${address}">`,
    ...(site.open ? [] : [meta("robots", "noindex")]),
    meta("og:type", "article"),
    meta("og:site_name", escaped(site.name)),
    meta("og:title", title),
    meta("og:description", description),
    meta("og:url", address),
    meta("og:image", escaped(`${origin}/preview/${id}.png`)),
    meta("og:image:width", "1200"),
    meta("og:image:height", "630"),
    meta("og:image:alt", `${title}. Reported by ${extent}.`),
    meta("twitter:card", "summary_large_image"),
  ];

  const link = ({ url }: Article, text: string, className = ""): string => (/^https?:/.test(url) ? `<a${className && ` class="${className}"`} href="${escaped(url)}" rel="noopener noreferrer">${escaped(text)}</a>` : escaped(text));
  const said = accounts(articles).filter((a) => a.article !== best).slice(0, ACCOUNTS);
  const body = [
    preview ? `<a class="desk-return" href="${reportPath(preview)}"><span>Read the AI report →</span>${escaped(preview.headline)}</a>` : "",
    `<h2 id="story-title" tabindex="-1" dir="auto">${title}</h2>`,
    `<p class="facts"><span><b>${extent}</b></span></p>`,
    best ? `<div class="intro"><p dir="auto">${escaped(best.summary)}</p><p class="meta"><span>Summary by ${escaped(siteName(best.domain))}</span></p></div>` : "",
    said.length > 0 ? `<h3>What outlets say</h3><ol class="accounts">${said.map(({ article: a }) => `<li><p class="meta">${link(a, siteName(a.domain), "site")}<span>${escaped(a.country)}</span></p><p class="account-text" dir="auto">${escaped(a.summary)}</p></li>`).join("")}</ol>` : "",
    `<h3>Reports</h3><ol class="reports">${articles.slice(0, REPORTS).map((a) => `<li>${link(a, a.title, "report")}<p class="meta"><span>${escaped(siteName(a.domain))}</span><span>${escaped(a.country)}</span></p></li>`).join("")}</ol>`,
  ];
  // Not a script that runs. A "<" could end it early.
  const data: StoryResponse = { path, articles, preview };
  const json = `<script type="application/json" id="story-data">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script>`;

  return html
    .replace(/<title>.*?<\/title>/, () => `<title>${title} | ${escaped(site.name)}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, () => meta("description", description))
    .replace("<!-- head -->", () => head.join("\n  "))
    .replace('<div id="list-page">', '<div id="list-page" hidden>')
    .replace(/<!-- story -->.*?<!-- \/story -->/s, () => `<article id="story" aria-labelledby="story-title">${body.join("")}</article>${json}`);
}

/** Search engines may list stories, but not every search someone could make. */
export function robots(site: Site, origin: string): string {
  return `User-agent: *\nDisallow: /api/\nDisallow: /*?q=\n${site.open ? `\nSitemap: ${origin}/sitemap.xml\n` : ""}`;
}

export function sitemap(stories: Listed[], days: string[], removals: Removals, origin: string, reports?: NewsReport[]): string {
  const entries = stories.map((s) => `<url><loc>${escaped(origin + pathOf(s, removals))}</loc><lastmod>${new Date(s.changedAt).toISOString()}</lastmod></url>`);
  if (reports) {
    entries.push(`<url><loc>${escaped(origin)}/reports</loc></url>`);
    for (const report of reports) entries.push(`<url><loc>${escaped(origin + reportPath(report))}</loc><lastmod>${new Date(report.updatedAt).toISOString()}</lastmod></url>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[`<url><loc>${escaped(origin)}/</loc></url>`, ...days.map((day) => `<url><loc>${escaped(origin)}/day/${day}</loc></url>`), ...entries].join("\n")}\n</urlset>\n`;
}
