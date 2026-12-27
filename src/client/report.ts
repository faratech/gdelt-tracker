import { coverage, pace, type Breakdown } from "../shared/coverage.ts";
import { filterLabel, utcDay } from "../shared/search.ts";
import { isSection, SECTIONS } from "../shared/sections.ts";
import { HOUR } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import { shareAddress } from "./address.ts";
import { h, plural } from "./dom.ts";
import { download, fileName } from "./export.ts";
import { headline, visibleStory, type Moment, type State } from "./state.ts";

export const utc = (ms: number | null): string => ms === null ? "Unknown" : new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

/** All views of an analysis use the same selection, even if new reports arrive
 * or a translation completes while the dialog is open. */
export function snapshot(state: State, moment: Moment) {
  const selection = state.reading && moment.focus ? [moment.focus] : moment.listed;
  const articles = [...new Map(selection.flatMap(({ seen }) => seen.map((a) => [a.url, a] as const))).values()]
    .sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));
  const shown = new Map(articles.map((a) => [a.url, headline(state, a).title]));
  const span = { from: moment.period.from, to: state.at ?? moment.period.to };
  const stats = coverage(articles, span, shown);
  const subject = state.view === "search" ? state.query.q : isSection(state.tab) ? SECTIONS[state.tab] : state.tab === "saved" ? "Saved stories" : "Top stories";
  const title = state.reading && moment.focus ? headline(state, visibleStory(moment.focus).lead).title : subject;
  const filters = [state.reading && subject, state.view === "search" && filterLabel({ domain: state.query.domain, language: state.query.language }), state.country,
    state.language, !state.reading && state.hideRead && "Unread only", !state.reading && state.rank === "rising" && "Rising only"].filter(Boolean).join(" · ");
  const { data } = state;
  const notices = [
    data?.sample && "Sample data with shifted dates.",
    data?.stale && "Cached results. Live data was unavailable.",
    data?.capped && "The result limit was reached. Some matches are missing.",
    data?.pending && "Full-text results are pending.",
    data?.archiveOnly && "Search covers archived headlines and descriptions.",
    data?.coveredFrom && data.coveredFrom > span.from && `Archive coverage before ${utc(data.coveredFrom)} is incomplete.`,
    stats.unplaced && `${plural(stats.unplaced, "report")} without a known country.`,
    stats.undated && `${plural(stats.undated, "report")} without a time omitted from the trend.`,
  ].filter(Boolean).join(" ");
  const sufficient = span.to - span.from >= 2 * HOUR && (!data?.coveredFrom || data.coveredFrom <= span.to - 2 * HOUR);
  const surges = sufficient ? selection.flatMap(({ seen, outlets, story }) => {
    if (outlets < 3) return [];
    const speed = pace(seen, span.to);
    const source = seen.includes(story.lead) ? story.lead : seen[0];
    return speed.breaking && source ? [{ ...speed, source }] : [];
  }).sort((a, b) => b.recent - a.recent) : [];
  return { title, filters, articles, shown, stats, notices, surges, sufficient, generated: Date.now(), url: shareAddress(location) };
}

export type Snapshot = ReturnType<typeof snapshot>;

export const methodology = "Counts cover the selected results, one report per URL. A publisher is a domain. Countries describe publishers. Times mark when GDELT first saw a report. Different publishers may carry the same wire story.";
export const surgeRule = "At least three publishers joined in the final hour, twice as many as in the previous hour or more, across at least two countries and two distinct headlines.";

export function sourceLink(a: Article, text: string): HTMLElement {
  return /^https?:\/\//i.test(a.url)
    ? h("a", { href: a.url, target: "_blank", rel: "noopener noreferrer", dir: "auto" }, text)
    : h("span", { dir: "auto" }, text);
}

/** Produce portable, printable HTML with no scripts, embeds or remote assets.
 * These fields may contain third-party markup, so build every node as text. */
export function downloadReport(data: Snapshot): void {
  const { stats, articles } = data;
  const doc = document.implementation.createHTMLDocument(`Coverage report · ${data.title}`);
  const charset = h("meta", null);
  charset.setAttribute("charset", "utf-8");
  doc.head.prepend(charset);
  doc.head.append(h("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
    h("meta", { name: "referrer", content: "no-referrer" }));
  // Only the exported file gets a stylesheet. The application does not
  // create or evaluate inline styles, including in detached documents.
  const stylesheet = `<style>
      body{margin:3rem auto;max-width:54rem;padding:0 1rem;font:16px/1.5 system-ui,sans-serif;color:#13193a;overflow-wrap:anywhere}
      h1,h2,h3{line-height:1.15;break-after:avoid}h2{margin-top:2rem;border-top:1px solid #c9cee2;padding-top:1rem}
      small,header{color:#4f5680}header{font-weight:650}a{color:#3043b5}li{margin-bottom:1rem;break-inside:avoid}
      table{font-size:0.9em;width:100%;border-collapse:collapse}th,td{text-align:right;border-bottom:1px solid #e3e6f3;padding:0.4rem}
      th:first-child,td:first-child{text-align:left}tr{break-inside:avoid}ol{padding-left:1.5rem}
      @media print{body{margin:0;font-size:10pt}li a::after{display:block;content:attr(href);font-size:.8em;color:#555}}
    </style>`;
  doc.documentElement.lang = "en";
  const body = doc.body;
  const table = (headings: string[], rows: (string | number)[][]) => h("table", null,
    h("thead", null, h("tr", null, ...headings.map((value) => h("th", { scope: "col" }, value)))),
    h("tbody", null, ...rows.map((row) => h("tr", null, ...row.map((v) => h("td", null, String(v)))))));
  body.append(h("header", null, "GDELT Tracker  /  Research report"), h("h1", { dir: "auto" }, data.title),
    h("p", null, data.filters), h("p", null, `${utc(stats.period.from)} – ${utc(stats.period.to)}`),
    h("p", null, h("strong", null, [plural(stats.reports, "report"), plural(stats.outlets, "publisher"),
      plural(stats.countries, "country", "countries"), plural(stats.languages, "language"), plural(stats.distinctHeadlines, "distinct headline")].join(" · "))),
    h("p", null, methodology), h("p", null, data.notices),
    h("small", null, `Generated ${utc(data.generated)} · `, h("a", { href: data.url }, "Open the live view"), ". Live results and local filters may change."));
  if (data.surges.length) {
    body.append(h("h2", null, "Rapidly growing coverage"), h("p", null, surgeRule),
      h("ul", null, ...data.surges.map((s) => h("li", null, sourceLink(s.source, s.source.title),
        ` · ${s.recent} new publishers, up from ${s.previous}`))));
  }
  body.append(h("h2", null, "Coverage over time"), table(["From", "Reports", "Publishers"],
    stats.timeline.map((b) => [utc(b.from), b.reports, b.outlets])));
  const groups = (heading: string, rows: Breakdown[]) => {
    if (rows.length) body.append(h("h2", null, heading), table(["Name", "Reports", "Share", "First seen"],
      rows.map((b) => [b.name, b.reports, `${(100 * b.reports / stats.reports).toFixed(1)}%`, utc(b.first)])));
  };
  groups("Publisher countries", stats.byCountry);
  groups("Publishers", stats.byPublisher);
  groups("Languages", stats.byLanguage);
  if (stats.entities.length) body.append(h("h2", null, "Repeated names"), h("p", null, "Estimated from capitalization in displayed headlines. Names may be ambiguous."),
    table(["Name", "Reports", "Publishers"], stats.entities.map((e) => [e.name, e.reports, e.outlets])));
  body.append(h("h2", null, "Sources"), h("ol", null, ...articles.map((a) => {
    const display = data.shown.get(a.url);
    return h("li", null, sourceLink(a, a.title), display && display !== a.title && h("div", { dir: "auto" }, `Translation · ${display}`),
      h("div", null, h("small", null, [a.domain, a.country, a.language, utc(a.seenAt)].filter(Boolean).join(" · "))));
  })));
  const html = doc.documentElement.outerHTML.replace("</head>", stylesheet + "</head>");
  download(fileName(data.title, utcDay(data.generated), "html"), "text/html;charset=utf-8", "<!doctype html>\n" + html);
}
