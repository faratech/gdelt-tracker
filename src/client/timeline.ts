import { ageBand, DAY, HOUR, MINUTE, TIMESPANS, type AgeBand, type Timespan } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import { h, plural } from "./dom.ts";
import type { TimeRange } from "./state.ts";

/** Bar width for each time range. GDELT's own resolution is 15 minutes. */
const BIN_MS: Record<Timespan, number> = {
  "1h": 15 * MINUTE,
  "6h": 15 * MINUTE,
  "24h": 30 * MINUTE,
  "3d": 2 * HOUR,
  "7d": 4 * HOUR,
};
const TICK_MS: Record<Timespan, number> = {
  "1h": 15 * MINUTE,
  "6h": HOUR,
  "24h": 4 * HOUR,
  "3d": 12 * HOUR,
  "7d": DAY,
};

export interface Bin {
  from: number;
  to: number;
  count: number;
  age: AgeBand;
}

export function toBins(articles: Article[], timespan: Timespan, now: number): Bin[] {
  const width = BIN_MS[timespan];
  const end = Math.floor(now / width) * width + width;
  const start = Math.floor((now - TIMESPANS[timespan].ms) / width) * width;
  const bins: Bin[] = [];
  const newest: number[] = [];
  for (let from = start; from < end; from += width) {
    bins.push({ from, to: from + width, count: 0, age: "older" });
    newest.push(0);
  }
  for (const { seenAt } of articles) {
    if (seenAt === null) continue;
    const index = Math.min(bins.length - 1, Math.floor((seenAt - start) / width));
    const bin = bins[index];
    if (!bin) continue;
    bin.count++;
    newest[index] = Math.max(newest[index] ?? 0, seenAt);
  }
  bins.forEach((bin, i) => {
    // Like the circles, a bar takes the colour of its newest article.
    bin.age = ageBand(newest[i] ?? null, now);
  });
  return bins;
}

export class Timeline {
  private readonly root: HTMLElement;
  private readonly onRange: (range: TimeRange | null) => void;
  private readonly plot = h("div", { className: "plot" });
  private readonly axis = h("div", { className: "axis" });
  private readonly brush = h("div", { className: "brush", hidden: true });
  private readonly readout = h("div", { className: "tip strip-tip", hidden: true });
  private readonly from = slider("Start of period");
  private readonly to = slider("End of period");
  private bins: Bin[] = [];
  private bars: HTMLElement[] = [];
  private range: TimeRange | null = null;
  private timespan: Timespan = "24h";
  private drag: { start: number; end: number } | null = null;

  constructor(root: HTMLElement, onRange: (range: TimeRange | null) => void) {
    this.root = root;
    this.onRange = onRange;
    root.append(this.from, this.to, this.plot, this.axis, this.readout);
    this.listen();
  }

  update(articles: Article[], timespan: Timespan, now: number, range: TimeRange | null): void {
    this.bins = toBins(articles, timespan, now);
    this.timespan = timespan;
    this.range = range;
    const max = Math.max(1, ...this.bins.map((b) => b.count));

    this.bars = this.bins.map((bin) => {
      const bar = h("div", { className: `bar age-${bin.age}` });
      bar.style.setProperty("--size", String(bin.count / max));
      if (bin.count === 0) bar.classList.add("is-empty");
      return bar;
    });
    this.plot.replaceChildren(...this.bars, this.brush);
    this.drawAxis();

    for (const input of [this.from, this.to]) {
      input.max = String(this.bins.length - 1);
      input.disabled = this.bins.length === 0;
    }
    const [start, end] = this.indexes(range);
    this.setSliders(start, end);
    this.showBrush(range ? start : null, end);
  }

  private drawAxis(): void {
    const first = this.bins[0];
    const last = this.bins.at(-1);
    if (!first || !last) return this.axis.replaceChildren();
    const step = TICK_MS[this.timespan];
    // Line ticks up with local clock time, including half-hour time zones.
    const offset = new Date(last.to).getTimezoneOffset() * MINUTE;
    const ticks: HTMLElement[] = [];
    for (let t = Math.ceil((first.from - offset) / step) * step + offset; t < last.to; t += step) {
      const left = ((t - first.from) / (last.to - first.from)) * 100;
      if (left < 2 || left > 97) continue;
      const tick = h("span", null, this.timespan === "7d" || this.timespan === "3d" ? dayLabel(t, step) : clock(t));
      tick.style.left = `${left}%`;
      ticks.push(tick);
    }
    this.axis.replaceChildren(...ticks);
  }

  private indexes(range: TimeRange | null): [number, number] {
    const last = Math.max(0, this.bins.length - 1);
    if (!range) return [0, last];
    const start = this.bins.findIndex((b) => b.to > range.from);
    const end = this.bins.findLastIndex((b) => b.from < range.to);
    return [Math.max(0, start), end < 0 ? last : end];
  }

  private setSliders(start: number, end: number): void {
    this.from.value = String(start);
    this.to.value = String(end);
    const a = this.bins[start];
    const b = this.bins[end];
    if (a) this.from.setAttribute("aria-valuetext", formatMoment(a.from));
    if (b) this.to.setAttribute("aria-valuetext", formatMoment(b.to));
  }

  private showBrush(start: number | null, end: number): void {
    this.brush.hidden = start === null;
    this.root.classList.toggle("has-range", start !== null);
    if (start === null) return;
    const size = 100 / this.bins.length;
    this.brush.style.left = `${start * size}%`;
    this.brush.style.width = `${(end - start + 1) * size}%`;
    this.bars.forEach((bar, i) => bar.classList.toggle("is-in", i >= start && i <= end));
  }

  private commit(start: number, end: number): void {
    const a = this.bins[Math.min(start, end)];
    const b = this.bins[Math.max(start, end)];
    if (!a || !b) return;
    const all = a === this.bins[0] && b === this.bins.at(-1);
    this.onRange(all ? null : { from: a.from, to: b.to });
  }

  private binAt(clientX: number): number {
    const box = this.plot.getBoundingClientRect();
    const index = Math.floor(((clientX - box.left) / box.width) * this.bins.length);
    return Math.max(0, Math.min(this.bins.length - 1, index));
  }

  private listen(): void {
    this.plot.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || this.bins.length === 0) return;
      this.plot.setPointerCapture(event.pointerId);
      const index = this.binAt(event.clientX);
      this.drag = { start: index, end: index };
      this.showBrush(index, index);
    });
    this.plot.addEventListener("pointermove", (event) => {
      if (this.bins.length === 0) return;
      const index = this.binAt(event.clientX);
      this.showReadout(index);
      if (!this.drag) return;
      this.drag.end = index;
      this.showBrush(Math.min(this.drag.start, index), Math.max(this.drag.start, index));
    });
    this.plot.addEventListener("pointerup", () => {
      const drag = this.drag;
      this.drag = null;
      if (!drag) return;
      const [start, end] = this.indexes(this.range);
      // Clicking the one selected bar again clears it.
      const again = this.range && drag.start === drag.end && start === end && start === drag.start;
      if (again) this.onRange(null);
      else this.commit(drag.start, drag.end);
    });
    this.plot.addEventListener("pointercancel", () => {
      this.drag = null;
      const [start, end] = this.indexes(this.range);
      this.showBrush(this.range ? start : null, end);
    });
    this.plot.addEventListener("pointerleave", () => (this.readout.hidden = true));

    this.from.addEventListener("input", () => {
      this.commit(Math.min(Number(this.from.value), Number(this.to.value)), Number(this.to.value));
    });
    this.to.addEventListener("input", () => {
      this.commit(Number(this.from.value), Math.max(Number(this.from.value), Number(this.to.value)));
    });
  }

  private showReadout(index: number): void {
    const bin = this.bins[index];
    if (!bin) return;
    this.readout.hidden = false;
    this.readout.replaceChildren(
      h("strong", null, plural(bin.count, "article")),
      h("small", null, formatRange(bin)),
    );
    const half = this.readout.offsetWidth / 2;
    const center = ((index + 0.5) / this.bins.length) * this.plot.offsetWidth;
    const left = Math.max(half, Math.min(this.plot.offsetWidth - half, center));
    this.readout.style.left = `${left}px`;
  }
}

function slider(label: string): HTMLInputElement {
  const input = h("input", { type: "range", min: "0", step: "1", className: "visually-hidden" });
  input.setAttribute("aria-label", label);
  return input;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric" });
const clock = (time: number): string => timeFormat.format(time);

function dayLabel(time: number, step: number): string {
  const date = new Date(time);
  return step < DAY && date.getHours() !== 0 ? clock(time) : dayFormat.format(time);
}

const formatMoment = (time: number): string => `${dayFormat.format(time)}, ${clock(time)}`;

export function formatRange({ from, to }: TimeRange): string {
  const sameDay = new Date(from).toDateString() === new Date(to - 1).toDateString();
  return `${formatMoment(from)} to ${sameDay ? clock(to) : formatMoment(to)}`;
}
