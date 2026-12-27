import { byId, h, plural } from "./dom.ts";
import { STEPS } from "./dock.ts";
import { Marks } from "./marks.ts";
import { candidates, fullPeriod, passes, type Period, type State } from "./state.ts";

const format = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Both handles and the preview refer to the original time span, so a
 * selection can always be widened again without reloading the search. */
export function setUpRange(state: State, apply: (window: Period | null) => void): void {
  const dialog = byId("range-dialog", HTMLDialogElement);
  const content = byId("range-content", HTMLDivElement);
  const range = (label: string, min: number, max: number) => {
    const control = h("input", { type: "range", min: String(min), max: String(max), step: "1" });
    control.setAttribute("aria-label", label);
    return control;
  };
  const start = range("Start time", 0, STEPS - 1);
  const end = range("End time", 1, STEPS);
  const from = h("output", null);
  const to = h("output", null);
  const count = h("p", { className: "helper" });
  count.setAttribute("aria-live", "polite");
  const marks = new Marks(STEPS, 1000, 56);
  const preview = h("div", { className: "window-preview" }, marks.svg);
  const reset = h("button", { type: "button" }, "Full period");
  const show = h("button", { type: "button", className: "solid" }, "Apply range");
  content.append(preview, h("label", null, "From", from, start), h("label", null, "Through", to, end),
    count, h("div", { className: "actions form-end" }, reset, show));
  byId("range-time", HTMLButtonElement).addEventListener("click", () => {
    const span = fullPeriod(state);
    const step = (span.to - span.from) / STEPS;
    if (step <= 0) return;
    const selected = state.window ?? span;
    start.valueAsNumber = Math.round((selected.from - span.from) / step);
    end.valueAsNumber = Math.round((selected.to - span.from) / step);
    const standing = candidates(state);
    const stories = state.reading ? standing.filter((s) => s.key === state.focus) : standing;
    const all = stories.flatMap((story) => story.articles).filter(passes({ ...state, window: null }, "time"));
    marks.update(all, span, span.to);
    const chosen = () => ({
      from: Math.round(span.from + start.valueAsNumber * step),
      to: Math.round(span.from + end.valueAsNumber * step),
    });
    function update() {
      const selected = chosen();
      from.value = format.format(selected.from);
      to.value = format.format(selected.to);
      start.setAttribute("aria-valuetext", from.value);
      end.setAttribute("aria-valuetext", to.value);
      preview.style.setProperty("--from", `${start.valueAsNumber / STEPS * 100}%`);
      preview.style.setProperty("--to", `${end.valueAsNumber / STEPS * 100}%`);
      count.textContent = plural(all.filter((a) => a.seenAt !== null && a.seenAt >= selected.from && a.seenAt <= selected.to).length, "report") + " in this interval. Times are local.";
    }
    start.oninput = () => {
      if (start.valueAsNumber >= end.valueAsNumber) end.valueAsNumber = start.valueAsNumber + 1;
      update();
    };
    end.oninput = () => {
      if (end.valueAsNumber <= start.valueAsNumber) start.valueAsNumber = end.valueAsNumber - 1;
      update();
    };
    const finish = (window: Period | null) => {
      dialog.close();
      apply(window);
    };
    reset.onclick = () => finish(null);
    show.onclick = () => finish(start.valueAsNumber === 0 && end.valueAsNumber === STEPS ? null : chosen());
    update();
    dialog.showModal();
  });
}
