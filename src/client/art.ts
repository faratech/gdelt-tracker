// Local editorial illustrations and interactive coverage maps.
import shapes from "globe-shapes";
import { groundOf, layoutOf, PALE, spotsOf, spread, YELLOW, type Layout, type Spot } from "../shared/map.ts";
import type { Story } from "../shared/stories.ts";
import { h, plural } from "./dom.ts";
import { subjectOf, type Illustration } from "./editorial.ts";

export type Size = "large" | "small" | "wide";

/** A thematic illustration, or a coverage map on a widely reported story. */
export function art(story: Story, size: Size, illustration?: Illustration | null): HTMLElement | null {
  if (size === "wide") {
    const map = mapOf(story);
    if (map) return map;
  }
  const selected = illustration === undefined ? subjectOf(story).pictures[0] : illustration;
  if (!selected) return null;
  const frame = h("div", { className: `picture ${size} drawing editorial`, title: "AI-generated editorial illustration" },
    size !== "small" && h("span", { className: "credit" }, "Illustration"));
  if (size === "small") frame.dataset.art = selected;
  else frame.classList.add(`art-${selected}`);
  frame.setAttribute("role", "img");
  frame.setAttribute("aria-label", "Thematic illustration, generated with AI");
  return frame;
}

/** Load only the small illustrations near the viewport. */
const thumbnails = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting || !(target instanceof HTMLElement) || !target.dataset.art) continue;
    thumbnails.unobserve(target);
    target.classList.add(`art-${target.dataset.art}`);
    delete target.dataset.art;
  }
}, { rootMargin: "500px 0px" });

export function observeArt(root: Element): void {
  // Release removed rows whenever the feed changes, including long-lived tabs.
  thumbnails.disconnect();
  for (const frame of root.querySelectorAll(".editorial[data-art]")) thumbnails.observe(frame);
}

/** A late photo failure needs its own fallback after the feed was rendered. */
export function revealArt(frame: HTMLElement): void {
  if (frame.dataset.art) thumbnails.observe(frame);
}

function mapOf(story: Story): HTMLElement | null {
  const spots = spotsOf(story);
  if (!spread(spots)) return null;
  const ground = groundOf(story);
  const canvas = h("canvas", null);
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `Map of the outlets reporting this, in ${plural(spots.length, "country", "countries")}. First seen in ${spots[0]?.name ?? ""}.`);
  const frame = h("div", { className: "picture wide map" }, canvas);
  frame.style.setProperty("--ground", ground);
  const draw = (now?: number): void => drawMap(canvas, spots, ground, now);
  maps.set(canvas, draw);
  sized.observe(canvas);
  const start = (): void => play(canvas, draw);
  frame.addEventListener("pointerenter", start);
  if (!played.has(story.key)) {
    starts.set(canvas, () => {
      // Keep only a recent reading history in a long-running tab.
      if (played.size >= 500) played.delete(played.values().next().value!);
      played.add(story.key);
      start();
    });
    seen.observe(canvas);
  }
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
function drawMap(canvas: HTMLCanvasElement, spots: Spot[], ground: string, now = Infinity): void {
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

  const { unit, place, first, ends } = layoutOf([head, ...rest], w, high);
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

  g.lineCap = "round";
  for (const end of ends) {
    const part = done(end);
    if (part === 0) continue;
    // The first part of a bent line is a bent line too.
    const between = (a: number, b: number): number => a + (b - a) * part;
    const bend = [between(first.x, end.bend[0]), between(first.y, end.bend[1])] as const;
    const tip = [between(bend[0], between(end.bend[0], end.x)), between(bend[1], between(end.bend[1], end.y))] as const;
    for (const [color, width] of [[ground, 4.5], [YELLOW, 2]] as const) {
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
    g.lineWidth = 2.5;
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.stroke();
    g.fill();
  };
  const reached = ends.filter((end) => done(end) === 1);
  for (const end of reached) spotAt(end, PALE);
  spotAt(first, YELLOW);
  g.strokeStyle = YELLOW;
  g.lineWidth = 2;
  g.beginPath();
  g.arc(first.x, first.y, first.r + 6, 0, 7);
  g.stroke();
  drawNames(g, [first, ...ends], new Set([first, ...reached]), ground, w, high);
}

const stillness = matchMedia("(prefers-reduced-motion: reduce)");
/** Pictures that have played by themselves, by story. Opening it again does not start them. */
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
