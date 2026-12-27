import { DAY, MINUTE } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import { h } from "./dom.ts";
import { icon } from "./icons.ts";
import { Marks } from "./marks.ts";
import type { Period, State } from "./state.ts";

/** Steps across any period. For the home page's 12 hours that is GDELT's own 15 minutes. */
export const STEPS = 48;

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const date = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const day = new Intl.DateTimeFormat(undefined, { weekday: "short" });

/** A time of day, with the weekday or date if that would be unclear. */
export function formatMoment(time: number, now = Date.now()): string {
  if (Date.now() - time > 6 * DAY) return `${date.format(time)}, ${clock.format(time)}`;
  const sameDay = new Date(time).toDateString() === new Date(now).toDateString();
  return sameDay || now - time < DAY / 2 ? clock.format(time) : `${day.format(time)} ${clock.format(time)}`;
}

/** The end of a step. The last one stands for the latest news. */
export const timeOfStep = ({ from, to }: Period, step: number): number | null =>
  step >= STEPS - 1 ? null : from + ((step + 1) * (to - from)) / STEPS;

export const stepOfTime = ({ from, to }: Period, time: number | null): number =>
  time === null ? STEPS - 1 : Math.max(0, Math.min(STEPS - 1, Math.round(((time - from) / (to - from)) * STEPS) - 1));

/** Play, a clock, and the chart to drag through time. */
export class Dock {
  private readonly play = h("button", { type: "button", id: "play", className: "solid round" });
  private readonly clock = h("strong", { id: "clock" });
  private readonly range = h("button", { type: "button", className: "outline", id: "range-time" }, icon("time"), "Range");
  private readonly latest = h("button", { type: "button", id: "latest", className: "quiet" });
  private readonly gap = h("div", { className: "gap" }, h("span", null, "Incomplete before this"));
  private readonly marks = new Marks(STEPS, 1000, 56);
  private readonly scrub = h("input", { type: "range", id: "scrub", min: "0", max: String(STEPS - 1), step: "1" });
  private period: Period = { from: 0, to: 1 };

  constructor(root: HTMLElement, events: { toggle: () => void; latest: () => void; seek: (time: number | null) => void }) {
    this.scrub.setAttribute("aria-label", "Time");
    root.prepend(
      this.play,
      h("div", { className: "clock" }, this.clock, this.latest),
      this.range,
      h("div", { className: "plot" }, h("div", { className: "plot-area" }, this.gap, this.marks.svg), this.scrub),
    );
    this.play.addEventListener("click", events.toggle);
    this.latest.addEventListener("click", events.latest);
    this.scrub.addEventListener("input", () => events.seek(timeOfStep(this.period, Number(this.scrub.value))));
  }

  update(state: State, articles: Article[], period: Period, now: number): void {
    this.period = period;
    const { at, playing, data } = state;
    const label = playing ? "Pause" : at === null ? "Play from the start" : "Play";
    if (this.play.getAttribute("aria-label") !== label) {
      this.play.replaceChildren(icon(playing ? "pause" : "play"));
      this.play.setAttribute("aria-label", label);
      this.play.title = label;
    }
    this.play.disabled = this.scrub.disabled = articles.length === 0 && at === null;
    this.clock.textContent = data ? formatMoment(at ?? period.to, period.to) : "";
    this.range.disabled = !data || period.to <= period.from;
    this.range.setAttribute("aria-pressed", String(!!state.window));
    this.latest.textContent = at === null ? (state.window || state.query.range ? "End of range" : "Latest news") : "Jump to latest";
    this.latest.disabled = at === null;
    this.latest.hidden = !data;
    this.scrub.value = String(stepOfTime(period, at));
    this.scrub.setAttribute("aria-valuetext", at === null ? `${this.latest.textContent} · ${this.clock.textContent}` : formatMoment(at, period.to));
    this.marks.update(articles, period, now);

    const covered = data?.coveredFrom ?? null;
    this.gap.hidden = covered === null || covered < period.from + MINUTE;
    if (covered !== null) this.gap.style.width = `${Math.min(100, ((covered - period.from) / (period.to - period.from)) * 100)}%`;
  }
}
