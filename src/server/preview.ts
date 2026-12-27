// The picture that goes with a shared link: the headline, and a map if the
// story was taken up around the world.
import { Worker } from "node:worker_threads";
import { layoutOf, groundOf, PALE, spotsOf, spread, YELLOW } from "../shared/map.ts";
import { toStory } from "../shared/stories.ts";
import { MINUTE } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import type { Globe } from "../../scripts/land.ts";
import { Cache } from "./cache.ts";
import { escaped } from "./site.ts";

const [WIDE, HIGH] = [1200, 630];
const MARGIN = 60;
const TITLE = 54;
/** What the font file calls itself. */
const TITLE_FONT = "Bricolage Grotesque 96pt ExtraBold";
/** How many letters fit in a line, on average, and at most how many lines. */
const LETTERS = 34;
const LINES = 4;

/** Break a headline into lines, ending it early if it is very long. */
export function linesOf(title: string): string[] {
  const lines: string[] = [];
  for (const word of title.split(/\s+/)) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + word.length < LETTERS) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word.length > LETTERS ? `${word.slice(0, LETTERS - 1)}…` : word);
  }
  if (lines.length <= LINES) return lines;
  return [...lines.slice(0, LINES - 1), `${lines[LINES - 1]?.replace(/[\s.,;:…-]+$/, "")}…`];
}

/** Letters that fit on the lowest line, which the extent and the name share. */
const LOWEST = 72;

/** A stable card for shared editions. Project the actual atlas onto a sphere,
 * independent of each reader's searches, filters and live results. */
function editionCover(shapes: Globe, name: string): string {
  const radians = Math.PI / 180;
  const tilt = 18 * radians;
  const paths = ["", "", ""];
  for (const [, , coordinates] of shapes.countries) {
    for (let i = 0; i < coordinates.length; i += 2) {
      const longitude = (coordinates[i]! / 10 + 22) * radians;
      const latitude = coordinates[i + 1]! / 10 * radians;
      const north = Math.sin(latitude);
      const front = Math.cos(latitude) * Math.cos(longitude);
      const depth = north * Math.sin(tilt) + front * Math.cos(tilt);
      if (depth < 0.04) continue;
      const x = 980 + 344 * Math.cos(latitude) * Math.sin(longitude);
      const y = 330 - 344 * (Math.cos(tilt) * north - Math.sin(tilt) * front);
      if (x <= WIDE + 4 && y > -4 && y < HIGH + 4) {
        paths[Math.floor(Math.min(2, depth * 3))] += `M${x.toFixed(1)} ${y.toFixed(1)}h0`;
      }
    }
  }
  const land = paths.map((path, i) => `<path d="${path}" stroke="url(#land)" stroke-width="${2.7 + i * 0.95}" stroke-linecap="round" opacity="${0.5 + i * 0.25}"/>`);
  const size = Math.min(42, Math.floor(760 / name.length));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDE}" height="${HIGH}">
    <defs>
      <radialGradient id="glow" cx="80%" cy="48%" r="57%"><stop stop-color="#215369"/><stop offset="1" stop-color="#0c2030"/></radialGradient>
      <radialGradient id="sea" cx="32%" cy="28%" r="72%"><stop stop-color="#204c60"/><stop offset="1" stop-color="#071b29"/></radialGradient>
      <linearGradient id="land" x2="0%" y2="100%"><stop stop-color="#ffce70"/><stop offset=".65" stop-color="#ff7850"/><stop offset="1" stop-color="#ec472d"/></linearGradient>
    </defs>
    <rect width="${WIDE}" height="${HIGH}" fill="url(#glow)"/>
    <circle cx="980" cy="330" r="346" stroke="#488494" stroke-width="2" fill="url(#sea)"/>
    ${land.join("")}
    <g transform="translate(98 99) rotate(25)">
      <circle r="31" fill="#ed4c29"/>
      <g stroke="#fffaf0" fill="none" stroke-width="3"><ellipse rx="14" ry="30"/><path d="M-31 0h62M-27-14q27 8 54 0M-27 14q27-8 54 0"/></g>
    </g>
    <text x="149" y="114" font-family="${TITLE_FONT}" font-weight="800" font-size="${size}" fill="#fcfbf8">${escaped(name)}</text>
    <g font-family="Newsreader 16pt" font-weight="600" font-size="76" letter-spacing="-2" fill="#fcfbf8">
      <text x="65" y="304">How the world</text>
      <text x="65" y="389">covers the news</text>
    </g>
    <path d="M68 475h68" stroke="#ff7956" stroke-width="7"/>
    <text x="68" y="541" font-family="Geist" font-weight="600" font-size="27" fill="#b9d9de">Track stories. Compare sources.</text>
  </svg>`;
}

export interface ReportCover { headline: string; sourceCount: number }

export function previewOf(articles: Article[], shapes: Globe, name: string, report?: ReportCover): string {
  if (!articles.length && !report) return editionCover(shapes, name);
  const story = articles.length ? toStory(articles) : null;
  const ground = story ? groundOf(story) : "#0c2030";
  const lines = linesOf(report?.headline ?? story!.lead.title);
  const below = 130 + lines.length * TITLE * 1.12;
  const spots = story ? spotsOf(story) : [];
  const mapped = spread(spots);
  // Without a map, the headline stands in the middle.
  const high = mapped ? HIGH - below : (HIGH - below) / 2;
  const round = (n: number): string => n.toFixed(1);
  const map: string[] = [];
  const [head, ...rest] = spots;
  if (mapped && head) {
    const { unit, place, first, ends } = layoutOf([head, ...rest], WIDE, high);
    const lit = new Set([head, ...rest].map((s) => s.name));
    const r = Math.max(1, unit * 0.4);
    for (const [name, , dots] of shapes.countries) {
      let path = "";
      for (let i = 0; i < dots.length; i += 2) {
        const [x, y] = place((dots[i] ?? 0) / 10, (dots[i + 1] ?? 0) / 10);
        // A line of no length with round ends is a dot.
        if (x > -r && y > -r && x < WIDE + r && y < high + r) path += `M${round(x)} ${round(y)}h0`;
      }
      if (path) map.push(`<path d="${path}" stroke="${name === first.name ? YELLOW : PALE}" stroke-width="${round(2 * r)}" stroke-linecap="round" opacity="${lit.has(name) ? 0.92 : 0.2}"/>`);
    }
    for (const { x, y, bend } of ends) {
      const line = `<path d="M${round(first.x)} ${round(first.y)}Q${bend.map(round).join(" ")} ${round(x)} ${round(y)}" fill="none"`;
      map.push(`${line} stroke="${ground}" stroke-width="6"/>${line} stroke="${YELLOW}" stroke-width="3"/>`);
    }
    for (const { x, y, r } of ends) map.push(`<circle cx="${round(x)}" cy="${round(y)}" r="${round(r * 1.3)}" fill="${PALE}" stroke="${ground}" stroke-width="3"/>`);
    map.push(`<circle cx="${round(first.x)}" cy="${round(first.y)}" r="${round(first.r * 1.3)}" fill="${YELLOW}"/><circle cx="${round(first.x)}" cy="${round(first.y)}" r="${round(first.r * 1.3 + 8)}" fill="none" stroke="${YELLOW}" stroke-width="3"/>`);
  }
  const { outlets, countries } = story ?? { outlets: 0, countries: 0 };
  const extent = report ? `AI report · ${report.sourceCount} cited source${report.sourceCount === 1 ? "" : "s"}`
    : `Reported by ${outlets} ${outlets === 1 ? "outlet" : "outlets"}${countries > 1 ? ` in ${countries} countries` : ""}`;
  const room = LOWEST - extent.length;
  const signed = name.length <= room ? name : `${name.slice(0, room - 1).trimEnd()}…`;
  const text = lines.map((line, i) => `<text x="${MARGIN}" y="${round(high + 62 + i * TITLE * 1.12)}" font-family="${TITLE_FONT}" font-weight="800" font-size="${TITLE}" fill="${PALE}">${escaped(line)}</text>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDE}" height="${HIGH}"><rect width="${WIDE}" height="${HIGH}" fill="${ground}"/>${mapped ? `<svg width="${WIDE}" height="${round(high)}">${map.join("")}</svg><rect y="${round(high)}" width="${WIDE}" height="${round(below)}" fill="#0c2030"/>` : ""}${text.join("")}<g font-family="Geist" font-weight="600" font-size="26"><text x="${MARGIN}" y="${HIGH - 40}" fill="${YELLOW}">${extent}</text><text x="${WIDE - MARGIN}" y="${HIGH - 40}" text-anchor="end" fill="${PALE}">${escaped(signed)}</text></g></svg>`;
}

const IDLE_MS = 5 * MINUTE;

/** Makes the pictures on a thread of its own, as each takes a fraction of a second. */
export class Previews {
  private readonly made = new Cache<Promise<Uint8Array>>(200);
  private readonly waiting = new Map<number, { resolve: (png: Uint8Array) => void; reject: (error: Error) => void }>();
  private worker: Worker | null = null;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private asked = 0;
  private readonly name: string;

  /** @param name What the site calls itself, which goes in each picture. */
  constructor(name: string) {
    this.name = name;
  }

  /** @param key Tells this state of the story from others. */
  get(key: string, articles: Article[], report?: ReportCover): Promise<Uint8Array> {
    const known = this.made.get(key, Infinity);
    if (known) return known;
    const png = this.make(articles, report);
    this.made.set(key, png);
    png.catch(() => this.made.delete(key));
    return png;
  }

  private make(articles: Article[], report?: ReportCover): Promise<Uint8Array> {
    const worker = (this.worker ??= this.start());
    const number = ++this.asked;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.worker?.terminate(), IDLE_MS).unref();
    return new Promise((resolve, reject) => {
      this.waiting.set(number, { resolve, reject });
      worker.postMessage({ number, articles, name: this.name, report });
    });
  }

  private start(): Worker {
    const worker = new Worker(new URL("./preview-worker.js", import.meta.url));
    worker.unref();
    worker.on("message", ({ number, png }: { number: number; png: Uint8Array | null }) => {
      const asked = this.waiting.get(number);
      this.waiting.delete(number);
      if (png) asked?.resolve(png);
      else asked?.reject(new Error("A preview could not be drawn."));
    });
    worker.on("error", (error) => console.error("Previews could not be drawn.", error));
    worker.on("exit", () => {
      this.worker = null;
      for (const { reject } of this.waiting.values()) reject(new Error("The drawing of previews stopped."));
      this.waiting.clear();
    });
    return worker;
  }
}
