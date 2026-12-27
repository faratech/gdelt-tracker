import { idOf } from "../shared/links.ts";
import { paramsFromQuery } from "../shared/query.ts";
import { BRIEFING_SOURCES, type Article, type Briefing, type ErrorResponse } from "../shared/types.ts";
import { byId, h, plural } from "./dom.ts";
import { sourceLink } from "./report.ts";
import { headline, visibleStory, type Standing, type State } from "./state.ts";

/** Give distinct publishers a voice before including more from one outlet. */
function selected(focus: Standing) {
  const sites = new Set<string>();
  const reports: Article[] = [];
  for (const a of [visibleStory(focus).lead, ...focus.seen]) {
    if (sites.has(a.domain)) continue;
    sites.add(a.domain);
    reports.push(a);
    if (reports.length === BRIEFING_SOURCES) break;
  }
  return reports;
}

export function openBriefing(state: State, focus: Standing): void {
  const dialog = byId("briefing-dialog", HTMLDialogElement);
  const area = byId("briefing-content", HTMLDivElement);
  const sources = selected(focus);
  const index = new Map(sources.map((a) => [idOf(a.url), a]));
  const params = state.view === "search" ? paramsFromQuery(state.query) : new URLSearchParams({ story: idOf(focus.story.key) });
  for (const id of index.keys()) params.append("source", id);
  const status = h("p", { role: "status", className: "helper" });
  const run = h("button", { type: "button", className: "solid" }, "Generate summary");
  const output = h("ol", { className: "brief-points" });
  const controller = new AbortController();
  const about = h("p", null, `This sends the headlines, publisher names and available excerpts from ${plural(sources.length, "report")} to this site's configured AI service. Check the original sources for errors.`);
  const list = h("details", null, h("summary", null, `Review ${plural(sources.length, "source")}`),
    h("ol", null, ...sources.map((a) => h("li", null, sourceLink(a, a.title), h("p", { className: "caption" }, a.domain)))));
  area.replaceChildren(h("h3", { dir: "auto" }, headline(state, sources[0]!).title), about, list, status, output, run);
  dialog.addEventListener("close", () => {
    controller.abort();
    area.replaceChildren();
  }, { once: true });
  run.onclick = async () => {
    run.disabled = true;
    status.textContent = "Generating a summary…";
    try {
      const response = await fetch(`/api/summary?${params}`, { method: "POST", headers: { "X-GDELT-Request": "summary" }, signal: controller.signal });
      if (!response.ok) {
        const failure = await response.json() as ErrorResponse;
        status.textContent = failure.error.message;
        return;
      }
      const result = await response.json() as Briefing;
      const rows = result.points.map(({ text, sources }) => {
        if (!sources.length) throw new Error();
        const links = sources.map((id) => {
          const source = index.get(id);
          if (!source) throw new Error();
          return sourceLink(source, source.domain);
        });
        return h("li", null, h("p", null, text), h("div", { className: "citations" }, ...links));
      });
      output.replaceChildren(...rows);
      status.textContent = "AI-generated summary. Verify each point against its cited reports.";
      about.hidden = run.hidden = true;
      status.tabIndex = -1;
      status.focus();
    } catch {
      status.textContent = "Could not load a summary with sources. Please try again.";
    } finally {
      run.disabled = false;
      run.textContent = "Retry summary";
    }
  };
  dialog.showModal();
}
