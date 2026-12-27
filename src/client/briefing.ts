import { briefingSources } from "../shared/briefing.ts";
import { idOf } from "../shared/links.ts";
import { paramsFromQuery } from "../shared/query.ts";
import type { Briefing, ErrorResponse } from "../shared/types.ts";
import { byId, h, plural } from "./dom.ts";
import { icon } from "./icons.ts";
import { sourceLink } from "./report.ts";
import { headline, visibleStory, type Standing, type State } from "./state.ts";

export function summaryButton(state: State, focus: Standing): HTMLButtonElement {
  const button = h("button", { type: "button", className: "summarize", ariaHasPopup: "dialog" }, icon("sparkles"), "AI summary");
  button.onclick = () => openBriefing(state, focus);
  return button;
}

function openBriefing(state: State, focus: Standing): void {
  const dialog = byId("briefing-dialog", HTMLDialogElement);
  const area = byId("briefing-content", HTMLDivElement);
  const local = state.aiLocal;
  const sources = briefingSources(visibleStory(focus).lead, focus.seen);
  const index = new Map(sources.map((a) => [idOf(a.url), a]));
  const params = state.view === "search" ? paramsFromQuery(state.query) : new URLSearchParams({ story: idOf(focus.story.key) });
  for (const id of index.keys()) params.append("source", id);
  const status = h("p", { role: "status", className: "helper brief-status" });
  const run = h("button", { type: "button", className: "solid" }, "Generate summary");
  const output = h("ol", { className: "brief-points" });
  const controller = new AbortController();
  const about = h("p", { hidden: local }, `This sends the headlines, publisher names and available excerpts from ${plural(sources.length, "report")} to this site's configured AI service. Check the original sources for errors.`);
  const list = h("details", null, h("summary", null, `Review ${plural(sources.length, "source")}`),
    h("ol", null, ...sources.map((a) => h("li", null, sourceLink(a, a.title), a.summary && h("p", { dir: "auto" }, a.summary), h("p", { className: "caption" }, a.domain)))));
  const basis = sources.some((a) => a.summary) ? "headlines and excerpts" : "headlines only";
  const note = h("p", { className: "brief-note" }, local
    ? `AI selected these passages from ${plural(sources.length, "report")}. Wording is the publishers’ own. Details may change.`
    : `Based on ${basis} from ${plural(sources.length, "report")}. AI can make mistakes. Check the sources.`);
  const loading = h("div", { className: "brief-loading", ariaHidden: "true", hidden: true }, h("i", null), h("i", null), h("i", null));
  area.replaceChildren(h("h3", { dir: "auto" }, headline(state, sources[0]!).title), about, loading, output, status, run, note, list);
  dialog.addEventListener("close", () => {
    controller.abort();
    area.replaceChildren();
  }, { once: true });
  run.onclick = async () => {
    run.hidden = true;
    loading.hidden = false;
    status.textContent = `Summarizing ${plural(sources.length, "report")}…`;
    const slow = window.setTimeout(() => {
      status.textContent = "Still working. You can review the sources below while you wait.";
    }, 10_000);
    try {
      const response = await fetch(`/api/summary?${params}`, { method: "POST", headers: { "X-GDELT-Request": "summary" }, signal: controller.signal });
      if (!response.ok) {
        const failure = await response.json() as ErrorResponse;
        status.textContent = failure.error.message;
        return;
      }
      const result = await response.json() as Briefing;
      if (!result.points.length) throw new Error();
      const title = area.querySelector("h3")!;
      const rows = result.points.map(({ text, sources, kind }) => {
        if (!sources.length || !text.trim()) throw new Error();
        const links = sources.map((id) => {
          const source = index.get(id);
          if (!source) throw new Error();
          // A publisher may have corrected an article since the list loaded.
          if (local && !(kind === "excerpt" ? source.summary : source.title).includes(text)) throw new Error();
          const link = sourceLink(source, source.domain);
          link.title = source.title;
          return link;
        });
        return h("li", null, h("p", { dir: "auto" }, text), h("div", { className: "citations" }, ...links, kind && h("span", null, kind === "headline" ? "Headline" : "Excerpt")));
      });
      if (result.points.some((p) => p.text === title.textContent)) title.hidden = true;
      output.replaceChildren(...rows);
      status.classList.add("visually-hidden");
      status.textContent = "Summary ready. Each point links to its sources.";
      about.hidden = true;
    } catch {
      status.textContent = "Could not load a summary with sources. Please try again.";
    } finally {
      window.clearTimeout(slow);
      loading.hidden = true;
      run.hidden = output.childElementCount > 0;
      run.textContent = "Retry summary";
      if (!run.hidden) list.open = true;
    }
  };
  dialog.showModal();
  // Only the reader's explicit click starts inference. External providers
  // retain the additional disclosure and confirmation inside the dialog.
  if (local) run.click();
}
