// Pictures the page draws itself, where a story has no photo: a map of who is
// reporting it, or for small rows a drawing of the subject.
import shapes from "globe-shapes";
import { findCountry } from "../shared/countries.ts";
import { sectionsOf, type Section } from "../shared/sections.ts";
import type { Story } from "../shared/stories.ts";
import { h, plural } from "./dom.ts";
import { DRAWINGS } from "./drawings.ts";
import { positionOf, RAD, toPlaces } from "./places.ts";
import { drawingFor } from "./topics.ts";

export type Size = "large" | "small" | "wide";

/** One dark colour for each section, the same in both themes. */
const GROUNDS: Record<Section | "none", string> = {
  none: "#39406b",
  world: "#2b3bb3",
  politics: "#7a2e6e",
  business: "#0f6b5c",
  technology: "#0d6a86",
  science: "#5b3bb0",
  health: "#a82f55",
  sport: "#ab4a0d",
  culture: "#8a6206",
};
const PALE = "#ffffff";
const YELLOW = "#ffd166";

/** Enough reports to tell a story's section. */
const ASKED = 40;

function groundOf(story: Story): string {
  const sections = sectionsOf(story.articles.slice(0, ASKED));
  // Almost anything abroad counts as world, so another subject says more.
  return GROUNDS[sections.find((s) => s !== "world") ?? sections[0] ?? "none"];
}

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
  maps.set(canvas, () => drawMap(canvas, spots, ground, size));
  sized.observe(canvas);
  frame.append(canvas);
  if (size !== "wide") return frame;
  return h("figure", { className: "map" }, frame, h("figcaption", null, "Where the outlets reporting this are, which may not be where it happened"));
}

/** What to draw on each map once it has a size, and when that changes. */
const maps = new WeakMap<Element, () => void>();
const sized = new ResizeObserver((entries) => {
  for (const { target } of entries) maps.get(target)?.();
});

interface Spot {
  name: string;
  outlets: number;
  lng: number;
  lat: number;
}

/** The countries reporting a story: where it was first seen, then those with the most outlets. */
export function spotsOf({ articles }: Story): Spot[] {
  const { places } = toPlaces(articles);
  const earliest = new Map<string, number>();
  for (const { country, seenAt } of articles) {
    const name = findCountry(country)?.name;
    if (name && seenAt !== null) earliest.set(name, Math.min(seenAt, earliest.get(name) ?? Infinity));
  }
  const start = (name: string): number => earliest.get(name) ?? Infinity;
  // GDELT rounds times to a quarter of an hour, so several can be first. The one with the most outlets is taken.
  const first = places.reduce<(typeof places)[number] | undefined>((a, b) => (a && start(a.name) <= start(b.name) ? a : b), undefined);
  return (first ? [first, ...places.filter((p) => p !== first)] : []).map(({ name, outlets }) => {
    const [x, y, z] = positionOf(name);
    return { name, outlets, lng: Math.atan2(x, z) / RAD, lat: Math.asin(y) / RAD };
  });
}

/** Degrees from north to south that a map shows, at least and at most. */
const NEAREST = 34;
const FARTHEST = 100;
/** The map closes in on the countries that together have this share of the outlets. Lines lead to the rest. */
const SHARE = 0.75;
const MAX_LINES = 18;
/** Land beyond these is not drawn, or is empty. */
const [SOUTH, NORTH] = [-57, 80];

export interface Frame {
  lng: number;
  lat: number;
  /** Degrees shown from top to bottom. */
  tall: number;
}

const apart = (a: number, b: number): number => ((a - b + 540) % 360) - 180;

/** The part of the world to show, for a picture this many times as wide as high. */
export function frameOf(spots: Spot[], shape: number): Frame {
  const all = spots.reduce((sum, s) => sum + s.outlets, 0);
  const [first] = spots;
  if (!first) return { lng: 0, lat: 20, tall: FARTHEST };
  const near = [first];
  let held = first.outlets;
  for (const spot of spots.slice(1)) {
    if (held >= all * SHARE) break;
    near.push(spot);
    held += spot.outlets;
  }
  const from = near.map((s) => apart(s.lng, first.lng));
  const [west, east] = [Math.min(...from), Math.max(...from)];
  const [south, north] = [Math.min(...near.map((s) => s.lat)), Math.max(...near.map((s) => s.lat))];
  const lat = (south + north) / 2;
  // Room around the outermost countries, which are more than a point.
  const wide = ((east - west) * Math.cos(lat * RAD) * 1.35) / shape;
  const wanted = Math.max(NEAREST, wide, (north - south) * 1.5);
  const tall = Math.min(FARTHEST, wanted);
  if (wanted > FARTHEST) {
    // They do not all fit, so face where most of the outlets are, and keep the first country in sight.
    const middle = (of: (s: Spot) => number): number => near.reduce((sum, s) => sum + of(s) * s.outlets, 0) / held;
    const edge = (tall * shape) / 2 / Math.cos(20 * RAD) - 25;
    const turn = Math.max(-edge, Math.min(edge, (middle((s) => apart(s.lng, first.lng)) + (west + east) / 2) / 2));
    return { lng: first.lng + turn, lat: Math.max(SOUTH + tall / 2, Math.min(NORTH - tall / 2, middle((s) => s.lat))), tall };
  }
  return { lng: first.lng + (west + east) / 2, lat: Math.max(SOUTH + tall / 2, Math.min(NORTH - tall / 2, lat)), tall };
}

function drawMap(canvas: HTMLCanvasElement, spots: Spot[], ground: string, size: Size): void {
  const scale = Math.min(2, devicePixelRatio || 1);
  const [w, high] = [canvas.clientWidth, canvas.clientHeight];
  const g = canvas.getContext("2d");
  const [first, ...others] = spots;
  if (!g || !first || w === 0 || high === 0) return;
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(high * scale);
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.fillStyle = ground;
  g.fillRect(0, 0, w, high);

  const { lng, lat, tall } = frameOf(spots, w / high);
  const unit = high / tall;
  const across = unit * Math.cos(lat * RAD);
  const place = (x: number, y: number): [number, number] => [w / 2 + apart(x, lng) * across, high / 2 - (y - lat) * unit];

  const reporting = new Set(spots.map((s) => s.name));
  const dot = Math.max(0.55, unit * 0.4);
  for (const [name, , dots] of shapes.countries) {
    const lit = reporting.has(name);
    g.fillStyle = name === first.name ? YELLOW : PALE;
    g.globalAlpha = lit ? 0.92 : 0.2;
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

  const [fx, fy] = place(first.lng, first.lat);
  const small = size === "small";
  const thick = small ? 1.5 : 2;
  g.lineCap = "round";
  const ends = others.slice(0, MAX_LINES).map((spot) => ({ ...spot, at: place(spot.lng, spot.lat) }));
  for (const { at: [x, y] } of ends) {
    // Each line rises on its way, as a flight path does on a map.
    const bend = Math.min(high * 0.45, Math.hypot(x - fx, y - fy) * 0.28);
    for (const [color, width] of [[ground, thick + 2.5], [YELLOW, thick]] as const) {
      g.strokeStyle = color;
      g.lineWidth = width;
      g.beginPath();
      g.moveTo(fx, fy);
      g.quadraticCurveTo((fx + x) / 2, (fy + y) / 2 - bend, x, y);
      g.stroke();
    }
  }
  const spotAt = (x: number, y: number, r: number, color: string): void => {
    g.fillStyle = color;
    g.strokeStyle = ground;
    g.lineWidth = small ? 1.5 : 2.5;
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.stroke();
    g.fill();
  };
  const most = Math.max(...spots.map((s) => s.outlets));
  const radius = (outlets: number): number => (small ? 2.5 : 4) + (small ? 2.5 : 6) * Math.sqrt(outlets / most);
  for (const { at: [x, y], outlets } of ends) spotAt(x, y, radius(outlets), PALE);
  const r = radius(first.outlets);
  spotAt(fx, fy, r, YELLOW);
  g.strokeStyle = YELLOW;
  g.lineWidth = thick;
  g.beginPath();
  g.arc(fx, fy, r + (small ? 3.5 : 6), 0, 7);
  g.stroke();
  if (!small) drawNames(g, [{ ...first, at: [fx, fy] }, ...ends], ground, w, high, radius);
}

const NAMED = 5;

/** Name the first country and the largest that have room. */
function drawNames(g: CanvasRenderingContext2D, spots: (Spot & { at: [number, number] })[], ground: string, w: number, high: number, radius: (outlets: number) => number): void {
  g.font = `600 14px ${getComputedStyle(document.body).fontFamily}`;
  g.textBaseline = "middle";
  g.lineJoin = "round";
  const taken = spots.map(({ at: [x, y], outlets }) => ({ x: x - radius(outlets), y: y - 8, right: x + radius(outlets), below: y + 8 }));
  let named = 0;
  for (const [i, { name, at: [x, y], outlets }] of spots.entries()) {
    if (named >= NAMED) break;
    const text = i === 0 ? `First seen: ${name}` : name;
    const wide = g.measureText(text).width;
    const gap = radius(outlets) + (i === 0 ? 12 : 6);
    // To the right, or else to the left, below or above.
    const free = [[x + gap, y], [x - gap - wide, y], [x - wide / 2, y + gap + 9], [x - wide / 2, y - gap - 9]].find(([left = 0, middle = 0]) => {
      if (left < 8 || left + wide > w - 8 || middle < 14 || middle > high - 14) return false;
      return !taken.some((t, other) => other !== i && left < t.right + 6 && left + wide + 6 > t.x && middle - 10 < t.below && middle + 10 > t.y);
    });
    if (!free) continue;
    const [left = 0, middle = 0] = free;
    taken.push({ x: left, y: middle - 10, right: left + wide, below: middle + 10 });
    named++;
    g.strokeStyle = ground;
    g.lineWidth = 5;
    g.strokeText(text, left, middle);
    g.fillStyle = i === 0 ? YELLOW : PALE;
    g.fillText(text, left, middle);
  }
}
