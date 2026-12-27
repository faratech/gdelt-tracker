import { briefingSources, publisherFiller } from "../shared/briefing.ts";
import { formatAge } from "../shared/time.ts";
import { idOf } from "../shared/links.ts";
import { paramsFromQuery } from "../shared/query.ts";
import type { Article, Briefing, ErrorResponse } from "../shared/types.ts";
import { reportMarkup } from "../shared/reportMarkup.ts";
import { opening, reportPath, type NewsReport } from "../shared/reports.ts";
import { Outlets } from "./prefs.ts";
import { watchReport } from "./revisions.ts";
import { addressOf } from "./address.ts";
import { byId, h, plural } from "./dom.ts";
import { icon } from "./icons.ts";
import { sourceLink } from "./report.ts";
import { coverageId, headline, isSaved, visibleStory, type Standing, type State } from "./state.ts";

const placeMarker = (name: string) => h("div", { className: "event-place" }, h("span", { className: "visually-hidden" }, "Location "), name);

export function summaryButton(state: State, focus: Standing): HTMLButtonElement {
  const button = h("button", { type: "button", className: "summarize", ariaHasPopup: "dialog" }, icon("sparkles"), "AI summary");
  if (state.newsDesk) button.title = "Read a detailed AI report with paragraph citations and updates";
  else if (state.aiRouter) button.title = "Summarize public headlines and excerpts with OpenRouter";
  button.onclick = () => openBriefing(state, focus);
  return button;
}

interface Point {
  text: string;
  sources: Article[];
  kind?: "headline" | "excerpt";
}

type CurrentReport = NewsReport & { checking?: boolean };

class SummaryError extends Error {}
class HeadlineOnly extends SummaryError {}
class EditionUnavailable extends SummaryError {}

/** Capture the visible sources and query before the feed can update. */
function prepare(state: State, focus: Standing) {
  const local = state.aiLocal;
  const story = coverageId(state, focus.story.key);
  const sources = briefingSources(visibleStory(focus).lead, focus.seen);
  const index = new Map(sources.map((a) => [idOf(a.url), a]));
  const params = state.view === "search" ? paramsFromQuery(state.query) : new URLSearchParams({ story });
  for (const id of index.keys()) params.append("source", id);
  const request = async (signal: AbortSignal) => {
    if (state.aiRouter && sources.length === 1 && (!sources[0]!.summary || publisherFiller(sources[0]!.summary))) {
      throw new HeadlineOnly("Only a headline is available so far.");
    }
    const response = await fetch(`/api/summary?${params}`, { method: "POST", headers: { "X-GDELT-Request": "summary" }, signal });
    if (!response.ok) {
      const failure = await response.json() as ErrorResponse;
      if (state.aiRouter && failure.error.code === "bad_request") throw new HeadlineOnly(failure.error.message);
      throw new SummaryError(failure.error.message);
    }
    const result = await response.json() as Briefing;
    if (!result.points.length || result.points.length > 3) throw new Error();
    const reviewed = new Set(result.reviewed ?? index.keys());
    if (!reviewed.size || [...reviewed].some((id) => !index.has(id))) throw new Error();
    const points: Point[] = result.points.map(({ text, sources, kind }) => {
      if (!sources.length || !text.trim()) throw new Error();
      const cited = sources.map((id) => {
        const source = index.get(id);
        if (!source || !reviewed.has(id)) throw new Error();
        // The publisher may have corrected an article since the list loaded.
        if (local && !(kind === "excerpt" ? source.summary : source.title).includes(text)) throw new Error();
        return source;
      });
      return { text, sources: cited, kind };
    });
    return { points, location: result.location, reviewed: sources.filter((a) => reviewed.has(idOf(a.url))) };
  };
  const limited = state.view === "search" || !!(state.country || state.language || state.window) || state.at !== null || new Outlets().all("hide").length > 0;
  const detailed = async (signal: AbortSignal, cachedOnly = false): Promise<CurrentReport | null> => {
    if (cachedOnly && limited) return null;
    const selected = new URLSearchParams(params);
    if (limited) selected.set("selection", "1");
    const query = limited ? selected : new URLSearchParams({ story });
    const response = await fetch(`/api/report?${query}`, {
      signal, ...(cachedOnly ? {} : { method: "POST", headers: { "X-GDELT-Request": "summary" } }),
    });
    if (!response.ok) {
      if (cachedOnly) return null;
      // A proxy can substitute its own HTML gateway page for the API error.
      // Preserve the brief fallback, but never retry provider quota errors.
      const failure = await response.json().catch(() => null) as ErrorResponse | null;
      if (response.status === 502 || response.status === 504 || failure?.error?.code === "upstream_failed") throw new EditionUnavailable();
      throw new SummaryError(failure?.error?.message || "Full articles are temporarily unavailable. Please try again shortly.");
    }
    const { report, checking, withheld } = await response.json() as { report: NewsReport | null; checking?: boolean; withheld?: boolean };
    if (withheld) throw new EditionUnavailable();
    if (report && limited && (report.id || report.sources.some((s) => index.get(s.id)?.url !== s.url))) throw new Error();
    return report && checking ? { ...report, checking } : report;
  };
  return { sources, request, detailed };
}

function citations(point: Point, timestamp = false): HTMLElement {
  const links = point.sources.map((source) => {
    const link = sourceLink(source, source.domain);
    link.title = source.title;
    return link;
  });
  const seenAt = point.sources[0]?.seenAt;
  const time = timestamp && point.sources.length === 1 && seenAt ? new Date(seenAt) : null;
  return h("div", { className: "citations" }, ...links,
    point.kind && h("span", null, point.kind === "headline" ? "Headline" : "Excerpt"),
    time && h("time", { dateTime: time.toISOString(), title: `First seen by GDELT on ${time.toLocaleString()}` },
      `Seen ${formatAge(time.getTime(), Date.now()).toLowerCase()}`));
}

function openBriefing(state: State, focus: Standing): void {
  const dialog = byId("briefing-dialog", HTMLDialogElement);
  const area = byId("briefing-content", HTMLDivElement);
  const local = state.aiLocal;
  const router = state.aiRouter;
  const { sources, request, detailed } = prepare(state, focus);
  const desk = state.newsDesk;
  const status = h("p", { role: "status", className: "helper brief-status" });
  const run = h("button", { type: "button", className: "solid" }, "Generate summary");
  const output = h("ol", { className: router ? "brief-points synthesis" : "brief-points" });
  const controller = new AbortController();
  const about = h("p", { hidden: local || router }, `This sends the headlines, publisher names and available excerpts from ${plural(sources.length, "report")} to this site's configured AI service. Check the original sources for errors.`);
  const list = h("details", null);
  const showReports = (reports: Article[]) => list.replaceChildren(h("summary", null, `Review ${plural(reports.length, "source")}`),
    h("ol", null, ...reports.map((a) => h("li", null, sourceLink(a, a.title), a.summary && h("p", { dir: "auto" }, a.summary), h("p", { className: "caption" }, a.domain)))));
  showReports(sources);
  const basis = (reports: Article[]) => reports.some((a) => a.summary) ? "headlines and excerpts" : "headlines only";
  const note = h("p", { className: "brief-note" }, local
    ? `AI selects key passages from ${plural(sources.length, "report")} in the publishers’ own words. Details may change.`
    : router ? "OpenRouter uses public headlines and excerpts. Check the linked reports for accuracy."
    : `Based on ${basis(sources)} from ${plural(sources.length, "report")}. AI can make mistakes. Check the sources.`);
  const loading = h("div", { className: "brief-loading", ariaHidden: "true", hidden: true }, h("i", null), h("i", null), h("i", null));
  const title = h("h3", { dir: "auto", hidden: router }, headline(state, sources[0]!).title);
  if (desk) note.textContent = "OpenRouter uses public article text when available. Each paragraph links to its sources.";
  const basisNote = h("p", { className: "brief-basis", hidden: true });
  area.replaceChildren(title, about, loading, basisNote, output, status, run, note, list);
  dialog.addEventListener("close", () => {
    controller.abort();
    dialog.classList.remove("has-report");
    area.replaceChildren();
  }, { once: true });
  run.onclick = async () => {
    run.hidden = true;
    loading.hidden = false;
    basisNote.hidden = true;
    status.textContent = desk ? "Reading public articles and comparing accounts…" : `Summarizing ${plural(sources.length, "report")}…`;
    const slow = window.setTimeout(() => {
      status.textContent = "Still working. You can review the sources below while you wait.";
    }, 10_000);
    try {
      if (desk) {
        let report: CurrentReport | null = null;
        let reason = "No readable article text was available.";
        try {
          report = await detailed(controller.signal);
        } catch (error) {
          if (!(error instanceof EditionUnavailable)) throw error;
          reason = "A checked article isn’t available yet.";
        }
        if (controller.signal.aborted) return;
        if (report) {
          // The same escaped template as the standalone page. No publisher
          // HTML or model-supplied link is ever passed to the HTML parser.
          const template = document.createElement("template");
          template.innerHTML = reportMarkup(report, true);
          const notice = h("div", { role: "status", className: "revision-notice" });
          dialog.classList.add("has-report");
          status.classList.add("visually-hidden");
          status.textContent = "Article ready. Each paragraph links to its sources.";
          area.replaceChildren(status, notice, template.content);
          dialog.scrollTop = 0;
          // An in-dialog jump must not change the feed URL or create a Back
          // entry. Opening the link in a new tab still goes to the article.
          const link = area.querySelector<HTMLAnchorElement>(".update-link");
          const log = area.querySelector<HTMLElement>("#updates");
          if (link && log) link.onclick = (event) => {
            if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
            event.preventDefault();
            log.tabIndex = -1;
            log.focus({ preventScroll: true });
            log.scrollIntoView({ block: "start" });
          };
          if (report.id) watchReport(report.id, report.updatedAt, notice, controller.signal, report.checking);
          return;
        }
        basisNote.hidden = false;
        basisNote.textContent = `Short brief · ${reason}`;
        status.textContent = "Checking the available headlines and excerpts…";
        note.textContent = "This brief uses only headlines and excerpts. Check the linked sources.";
      }
      const { points, location, reviewed } = await request(controller.signal);
      if (controller.signal.aborted) return;
      if (local && points.every((p) => p.kind === "headline")) {
        note.textContent = sources.length === 1
          ? "The summary uses this publisher’s headline. Open the source for more detail."
          : `AI compared ${plural(sources.length, "report")} and selected representative headlines. Check the sources for context.`;
      }
      if (router) {
        note.textContent = `OpenRouter summarized ${basis(reviewed)} from ${plural(reviewed.length, "report")}. Check the sources for accuracy.`;
        if (reviewed.length !== sources.length) showReports(reviewed);
      }
      const rows = points.map((point, i) => h("li", null, i === 0 && location && placeMarker(location), h("p", { dir: "auto" }, point.text), citations(point, true)));
      if (points.some((p) => p.text === title.textContent)) title.hidden = true;
      output.replaceChildren(...rows);
      status.classList.add("visually-hidden");
      status.textContent = "Summary ready. Each point links to its sources.";
      about.hidden = true;
    } catch (error) {
      if (controller.signal.aborted) return;
      status.textContent = error instanceof SummaryError ? error.message : "Could not load a summary with sources. Please try again.";
      if (error instanceof HeadlineOnly) {
        note.hidden = true;
        status.append(" ", sourceLink(sources[0]!, `Read at ${sources[0]!.domain}`));
      }
    } finally {
      window.clearTimeout(slow);
      loading.hidden = true;
      run.hidden = note.hidden || output.childElementCount > 0;
      run.textContent = "Retry summary";
      if (!run.hidden && !router) list.open = true;
    }
  };
  dialog.showModal();
  dialog.scrollTop = 0;
  // Custom chat endpoints require a separate confirmation.
  if (local || router) run.click();
}

/** Keep the display order even when two remote summaries run concurrently.
 * Closing the dialog stops further requests. */
export async function readDigest(state: State, listed: Standing[]): Promise<void> {
  if (!(state.aiLocal || state.aiRouter) || isSaved(state)) return;
  const dialog = byId("digest-dialog", HTMLDialogElement);
  const list = byId("digest-list", HTMLOListElement);
  const status = byId("digest-status", HTMLParagraphElement);
  const controller = new AbortController();
  const stories = listed.filter((s) => s.seen.length).slice(0, 5).map((focus) => {
    const { lead, key } = visibleStory(focus);
    const { title } = headline(state, lead);
    const url = addressOf(state, { story: coverageId(state, key), title: lead.title });
    const link = h("a", { href: url, dir: "auto" }, title);
    link.dataset.go = "";
    link.addEventListener("click", (event) => {
      if (!event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) dialog.close();
    });
    const output = h("div", { className: "digest-point" }, h("div", { className: "brief-loading", ariaHidden: "true" }, h("i", null), h("i", null)));
    const item = h("li", null, h("h3", null, link), output);
    return { ...prepare(state, focus), item, title, output, lead };
  });
  if (!stories.length) return;
  status.textContent = state.aiRouter
    ? `Summarizing ${plural(stories.length, "story", "stories")} with OpenRouter…`
    : `Selecting key passages from ${plural(stories.length, "story", "stories")}…`;
  list.replaceChildren(...stories.map((s) => s.item));
  dialog.addEventListener("close", () => {
    controller.abort();
    list.replaceChildren();
  }, { once: true });
  dialog.showModal();
  dialog.scrollTop = 0;
  let count = 0;
  let completed = 0;
  const updateStatus = () => {
    if (controller.signal.aborted) return;
    status.textContent = count
      ? `${plural(completed, "story", "stories")} · AI reviewed ${plural(count, "report")}. ` +
        (state.aiRouter ? "Generated with OpenRouter. Check the linked sources." : "Each passage uses the publisher’s own words.")
      : "Summaries are unavailable. Open a headline for full coverage.";
  };
  const read = async (entry: typeof stories[number]) => {
    if (controller.signal.aborted) return;
    try {
      if (state.newsDesk) {
        const report = await entry.detailed(controller.signal, true).catch(() => null);
        if (controller.signal.aborted) return;
        if (report?.id && /^[0-9a-z]{1,12}$/u.test(report.id) && report.happened[0]) {
          const full = h("a", { href: reportPath(report) }, "Read the article →");
          const place = report.location ? [placeMarker(report.location.text)] : [];
          entry.output.replaceChildren(...place, h("p", null, opening(report).summary.text), h("div", { className: "citations" }, full));
          count += report.sources.length;
          completed++;
          return;
        }
      }
      const { points, location, reviewed } = await entry.request(controller.signal);
      const point = points.find((p) => p.text !== entry.title && p.kind === "excerpt") ?? points.find((p) => p.text !== entry.title) ?? points[0]!;
      entry.output.replaceChildren(...(location ? [placeMarker(location)] : []), ...(point.text === entry.title ? [] : [h("p", { dir: "auto" }, point.text)]), citations(point));
      count += reviewed.length;
      completed++;
    } catch (error) {
      if (controller.signal.aborted) return;
      const limited = error instanceof HeadlineOnly;
      const retry = h("button", { type: "button", className: "plain" }, "Retry summary");
      retry.onclick = async () => {
        retry.disabled = true;
        retry.textContent = "Summarizing…";
        await read(entry);
        updateStatus();
      };
      entry.output.replaceChildren(h("p", { className: "caption" }, limited ? "Headline only. " : "Summary unavailable. ",
        sourceLink(entry.lead, `Read at ${entry.lead.domain}`)), !limited && state.aiRouter ? retry : "");
    }
  };
  const queue = stories.values();
  const next = async () => {
    for (const entry of queue) {
      if (controller.signal.aborted) break;
      await read(entry);
    }
  };
  await Promise.all(state.aiRouter ? [next(), next()] : [next()]);
  updateStatus();
}
