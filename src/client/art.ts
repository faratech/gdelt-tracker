// Pictures the page draws itself, where a story has no photo: a map of who is
// reporting it, or for small rows a drawing of the subject.
import shapes from "globe-shapes";
import { groundOf, layoutOf, PALE, spotsOf, spread, YELLOW, type Layout, type Spot } from "../shared/map.ts";
import type { Story } from "../shared/stories.ts";
import { h, plural } from "./dom.ts";
import { DRAWINGS } from "./drawings.ts";
import { drawingFor } from "./topics.ts";

export type Size = "large" | "small" | "wide";

export function art(story: Story, size: Size): HTMLElement | null {
  const spots = spotsOf(story);
  const drawing = size === "small" ? drawingFor(story.articles, story.lead) : null;
  // A map of one country says little beside a headline.
  if (!drawing && spots.length < (size === "small" ? 2 : 1)) return null;
  const frame = h("div", { className: `picture ${size} ${drawing ? "drawing" : "map"}` });
  const ground = groundOf(story);
  frame.style.setProperty("--ground", ground);
  if (drawing) {
    // The markup is our own, from drawings.ts, never from an article.
    frame.innerHTML = `<svg viewBox="0 -4 120 88" aria-hidden="true">${DRAWINGS[drawing]}</svg>`;
    return frame;
  }
  const canvas = h("canvas", null);
  const [first] = spots;
  if (size === "small") canvas.setAttribute("aria-hidden", "true");
  else {
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `Map of the outlets reporting this, in ${plural(spots.length, "country", "countries")}. First seen in ${first?.name ?? ""}.`);
  }
  const draw = (now?: number): void => drawMap(canvas, spots, ground, size, now);
  maps.set(canvas, draw);
  sized.observe(canvas);
  if (spread(spots)) {
    const start = (): void => play(canvas, draw);
    frame.addEventListener("pointerenter", start);
    const name = `${size} ${story.key}`;
    if (size !== "small" && !played.has(name)) {
      starts.set(canvas, () => {
        played.add(name);
        start();
      });
      seen.observe(canvas);
    }
  }
  frame.append(canvas);
  if (size !== "wide") return frame;
  return h("figure", { className: "map" }, frame, h("figcaption", null, "Where the outlets reporting this are, which may not be where it happened"));
}

/** What to draw on each map once it has a size, and when that changes. */
const maps = new WeakMap<Element, () => void>();
const sized = new ResizeObserver((entries) => {
  for (const { target } of entries) if (!running.has(target)) maps.get(target)?.();
});

/** Milliseconds for a line to arrive, and for the story to reach every country. */
const LINE_MS = 650;
const SPREAD_MS = 2600;

/** @param now Milliseconds since the story set off. Without it, all is drawn. */
function drawMap(canvas: HTMLCanvasElement, spots: Spot[], ground: string, size: Size, now = Infinity): void {
  const scale = Math.min(2, devicePixelRatio || 1);
  const [w, high] = [canvas.clientWidth, canvas.clientHeight];
  const g = canvas.getContext("2d");
  const [head, ...rest] = spots;
  if (!g || !head || w === 0 || high === 0) return;
  const [width, height] = [Math.round(w * scale), Math.round(high * scale)];
  if (canvas.width !== width || canvas.height !== height) [canvas.width, canvas.height] = [width, height];
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.fillStyle = ground;
  g.fillRect(0, 0, w, high);

  const small = size === "small";
  const { unit, place, first, ends } = layoutOf([head, ...rest], w, high, small);
  // Countries that were reached at the same time light up together.
  const times = [...new Set(spots.map((s) => s.start))].sort((a, b) => a - b);
  const leaves = (spot: Spot): number => (times.indexOf(spot.start) / Math.max(1, times.length - 1)) * SPREAD_MS;
  const done = (spot: Spot): number => (spot.name === first.name ? 1 : Math.max(0, Math.min(1, (now - leaves(spot)) / LINE_MS)));

  const lit = new Map(spots.map((s) => [s.name, done(s) === 1]));
  const dot = Math.max(0.55, unit * 0.4);
  for (const [name, , dots] of shapes.countries) {
    g.fillStyle = name === first.name ? YELLOW : PALE;
    g.globalAlpha = lit.get(name) ? 0.92 : 0.2;
    g.beginPath();
    for (let i = 0; i < dots.length; i += 2) {
      const [x, y] = place((dots[i] ?? 0) / 10, (dots[i + 1] ?? 0) / 10);
      if (x < -dot || y < -dot || x > w + dot || y > high + dot) continue;
      g.moveTo(x + dot, y);
      g.arc(x, y, dot, 0, 7);
    }
    g.fill();
  }
  g.globalAlpha = 1;

  const thick = small ? 1.5 : 2;
  g.lineCap = "round";
  for (const end of ends) {
    const part = done(end);
    if (part === 0) continue;
    // The first part of a bent line is a bent line too.
    const between = (a: number, b: number): number => a + (b - a) * part;
    const bend = [between(first.x, end.bend[0]), between(first.y, end.bend[1])] as const;
    const tip = [between(bend[0], between(end.bend[0], end.x)), between(bend[1], between(end.bend[1], end.y))] as const;
    for (const [color, width] of [[ground, thick + 2.5], [YELLOW, thick]] as const) {
      g.strokeStyle = color;
      g.lineWidth = width;
      g.beginPath();
      g.moveTo(first.x, first.y);
      g.quadraticCurveTo(...bend, ...tip);
      g.stroke();
    }
  }
  const spotAt = ({ x, y, r }: { x: number; y: number; r: number }, color: string): void => {
    g.fillStyle = color;
    g.strokeStyle = ground;
    g.lineWidth = small ? 1.5 : 2.5;
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.stroke();
    g.fill();
  };
  const reached = ends.filter((end) => done(end) === 1);
  for (const end of reached) spotAt(end, PALE);
  spotAt(first, YELLOW);
  g.strokeStyle = YELLOW;
  g.lineWidth = thick;
  g.beginPath();
  g.arc(first.x, first.y, first.r + (small ? 3.5 : 6), 0, 7);
  g.stroke();
  if (!small) drawNames(g, [first, ...ends], new Set([first, ...reached]), ground, w, high);
}

const stillness = matchMedia("(prefers-reduced-motion: reduce)");
/** Pictures that have played by themselves. A list is redrawn often, and must not start them again. */
const played = new Set<string>();
const running = new WeakSet<Element>();

/** Show the story going from country to country. */
function play(canvas: HTMLCanvasElement, draw: (now?: number) => void): void {
  if (running.has(canvas) || stillness.matches) return;
  running.add(canvas);
  const from = performance.now();
  const step = (): void => {
    const now = performance.now() - from;
    const over = now > SPREAD_MS + LINE_MS || !canvas.isConnected;
    draw(over ? Infinity : now);
    if (over) running.delete(canvas);
    else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** What to do when a picture is first seen. */
const starts = new WeakMap<Element, () => void>();
const seen = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      seen.unobserve(target);
      starts.get(target)?.();
    }
  },
  { threshold: 0.5 },
);

const NAMED = 5;

/** Name the first country and the largest that have room. Those not reached yet keep their room. */
function drawNames(g: CanvasRenderingContext2D, spots: Layout["first"][], reached: Set<Layout["first"]>, ground: string, w: number, high: number): void {
  g.font = `600 14px ${getComputedStyle(document.body).fontFamily}`;
  g.textBaseline = "middle";
  g.lineJoin = "round";
  const taken = spots.map(({ x, y, r }) => ({ x: x - r, y: y - 8, right: x + r, below: y + 8 }));
  let named = 0;
  for (const [i, spot] of spots.entries()) {
    if (named >= NAMED) break;
    const { name, x, y, r } = spot;
    const text = i === 0 ? `First seen: ${name}` : name;
    const wide = g.measureText(text).width;
    const gap = r + (i === 0 ? 12 : 6);
    // To the right, or else to the left, below or above.
    const free = [[x + gap, y], [x - gap - wide, y], [x - wide / 2, y + gap + 9], [x - wide / 2, y - gap - 9]].find(([left = 0, middle = 0]) => {
      if (left < 8 || left + wide > w - 8 || middle < 14 || middle > high - 14) return false;
      return !taken.some((t, other) => other !== i && left < t.right + 6 && left + wide + 6 > t.x && middle - 10 < t.below && middle + 10 > t.y);
    });
    if (!free) continue;
    const [left = 0, middle = 0] = free;
    taken.push({ x: left, y: middle - 10, right: left + wide, below: middle + 10 });
    named++;
    if (!reached.has(spot)) continue;
    g.strokeStyle = ground;
    g.lineWidth = 5;
    g.strokeText(text, left, middle);
    g.fillStyle = i === 0 ? YELLOW : PALE;
    g.fillText(text, left, middle);
  }
}
