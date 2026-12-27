import shapes from "globe-shapes";
import { findCountry } from "../shared/countries.ts";
import { ageBand, HOUR, type AgeBand } from "../shared/time.ts";
import { h, plural } from "./dom.ts";
import { middleOf, middles, positionOf, RAD, sunAt, vector, type Place, type Vector } from "../shared/places.ts";

export interface GlobeView {
  places: Place[];
  now: number;
  country: string | null;
  playing: boolean;
  /** Describes the newest report of a place. */
  when: (time: number) => string;
}

type Paint = Record<AgeBand | "night" | "day" | "dot" | "ink" | "paper" | "rim", string>;

const NARROW = 760;
const MAX_ZOOM = 5;
const stillness = matchMedia("(prefers-reduced-motion: reduce)");

const toVectors = (tenths: number[]): Vector[] =>
  Array.from({ length: tenths.length / 2 }, (_, i) => vector((tenths[2 * i] ?? 0) / 10, (tenths[2 * i + 1] ?? 0) / 10));
const LAND = shapes.countries.map(([name, [lng, lat], dots]) => {
  middles.set(name, [lng / 10, lat / 10]);
  return { name, points: toVectors(dots) };
});
const COASTS = shapes.coasts.map(toVectors);
const BORDERS = shapes.borders.map(toVectors);

/** A globe of dots. Countries reporting a story light up, with a beam as tall as their share of it. */
export class Globe {
  private readonly canvas: HTMLCanvasElement;
  private readonly stage: HTMLElement;
  private readonly onSelect: (country: string | null) => void;
  private readonly onFree: (free: boolean) => void;
  private readonly tip = h("div", { className: "tip", hidden: true });
  private paint!: Paint;
  private view: GlobeView = { places: [], now: Date.now(), country: null, playing: false, when: String };
  /** Whether scrolling zooms. In a small globe it should scroll the page. */
  zooms = false;
  private flat = false;
  private rotation = [1, 0, 1, 0] as [number, number, number, number];

  project(flat: boolean): void {
    this.flat = flat;
    this.tip.hidden = true;
    this.spin = 0;
    this.canvas.classList.toggle("flat", flat);
    this.follow();
    this.update(this.view);
  }
  private lng = -20;
  private lat = 18;
  private zoom = 1;
  private x: number | null = null;
  private y: number | null = null;
  private goal: { lng: number; lat: number } | null = null;
  /** The person has turned the globe, so it no longer turns by itself. */
  private free = false;
  private spin = 0;
  private frame = 0;
  private spots: { x: number; y: number; name: string }[] = [];
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private moved = false;

  constructor(canvas: HTMLCanvasElement, stage: HTMLElement, onSelect: (country: string | null) => void, onFree: (free: boolean) => void) {
    [this.canvas, this.stage, this.onSelect, this.onFree] = [canvas, stage, onSelect, onFree];
    canvas.after(this.tip);
    this.setTheme();
    const resized = new ResizeObserver(() => {
      // On a new screen size the globe goes straight to its place.
      this.x = null;
      this.wake();
    });
    resized.observe(canvas);
    new ResizeObserver(() => this.wake()).observe(stage);
    void document.fonts.ready.then(() => this.wake());
    this.listen();
  }

  /** Read the colours again after the theme changes. */
  setTheme(): void {
    const style = getComputedStyle(this.canvas);
    const read = (name: string): string => style.getPropertyValue(name).trim();
    this.paint = {
      new: read("--age-new"), recent: read("--age-recent"), older: read("--age-older"),
      night: read("--night"), day: read("--day"), dot: read("--dot"), ink: read("--ink"), paper: read("--paper"), rim: read("--rim"),
    };
    this.wake();
  }

  update(view: GlobeView): void {
    this.view = view;
    const { places, country, playing, now } = view;
    const chosen = places.filter((p) => p.name === country);
    // During a replay, face the places that have just joined.
    const joining = playing ? places.filter((p) => now - p.newest < HOUR / 2) : [];
    const facing = chosen.length > 0 ? chosen : playing ? joining : places;
    this.goal = middleOf(facing) ?? this.goal;
    this.canvas.setAttribute("aria-label", describe(places).replace(/^Globe/, this.flat ? "World map" : "Globe"));
    this.wake();
  }

  /** Turn by itself again, towards the story. */
  follow(): void {
    this.zoom = 1;
    this.setFree(false);
    this.wake();
  }

  private setFree(free: boolean): void {
    if (free === this.free) return;
    this.free = free;
    this.onFree(free);
  }

  // ---- Movement ------------------------------------------------------------

  private wake(): void {
    if (this.frame === 0) this.frame = requestAnimationFrame((time) => this.step(time));
  }

  private step(time: number): void {
    this.frame = 0;
    if (!this.canvas.clientWidth || !this.canvas.clientHeight) return;
    if (this.flat) return this.draw(time, 0, 0, 0, false);
    const still = stillness.matches;
    let moving = false;
    if (this.pointers.size === 0 && !this.free && this.goal) {
      const turn = ((this.goal.lng - this.lng + 540) % 360) - 180;
      const tilt = this.goal.lat - this.lat;
      const share = still ? 1 : 0.075;
      this.lng += turn * share;
      this.lat += tilt * share;
      moving = Math.abs(turn) + Math.abs(tilt) > 0.05;
    } else if (this.pointers.size === 0 && !still && Math.abs(this.spin) > 0.02) {
      this.lng += this.spin;
      this.spin *= 0.95;
      moving = true;
    }
    this.lng = ((this.lng + 540) % 360) - 180;

    const { x, y, radius } = this.place();
    const glide = (from: number | null, to: number): number => (from === null || still || Math.abs(to - from) < 0.5 ? to : from + (to - from) * 0.14);
    this.x = glide(this.x, x);
    this.y = glide(this.y, y);
    if (this.x !== x || this.y !== y) moving = true;
    this.draw(time, this.x, this.y, radius * this.zoom, moving || this.pointers.size > 0 || this.view.playing);
    const ripples = this.view.playing && !still && this.view.places.some((p) => this.joined(p));
    if (moving || ripples) this.wake();
  }

  /** The globe fills the space the page leaves for it. On a wide page it reaches a little past it. */
  private place(): { x: number; y: number; radius: number } {
    const outer = this.canvas.getBoundingClientRect();
    const box = this.stage.getBoundingClientRect();
    const narrow = outer.width <= NARROW;
    const radius = Math.max(0, narrow ? Math.min(box.width * 0.42, box.height * 0.46) : Math.min(box.width * 0.46, box.height * 0.6));
    return {
      x: box.left - outer.left + box.width / 2,
      y: box.top - outer.top + (narrow ? box.height / 2 : Math.max(box.height / 2, radius + 12)),
      radius,
    };
  }

  private readonly joined = (place: Place): boolean => this.view.now - place.newest < HOUR / 4;

  /** Where a point is, seen from the front: x to the right, y up, and z towards the viewer. */
  private turn([px, py, pz]: Vector): Vector {
    const [ca, sa, cb, sb] = this.rotation;
    const x = px * ca - pz * sa;
    const z = px * sa + pz * ca;
    return [x, py * cb - z * sb, py * sb + z * cb];
  }

  // ---- Drawing -------------------------------------------------------------

  private draw(time: number, cx: number, cy: number, r: number, moving: boolean): void {
    const { canvas, paint } = this;
    const { places, now, country } = this.view;
    const scale = Math.min(2, devicePixelRatio || 1);
    const [w, high] = [canvas.clientWidth, canvas.clientHeight];
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(high * scale)) {
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(high * scale);
    }
    const g = canvas.getContext("2d");
    if (!g) return;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.clearRect(0, 0, w, high);
    this.spots = [];
    if (this.flat) return this.drawMap(g, w, high);
    if (r < 40) return;
    const [a, b] = [this.lng * RAD, this.lat * RAD];
    this.rotation = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
    this.drawBall(g, cx, cy, r);

    const heat = new Map(places.map((p) => [p.name, p]));
    // Zoomed in, the dots grow less than the land, so that its shape stays clear.
    const size = r / 155 / this.zoom ** 0.55;
    for (const { name, points } of LAND) {
      const hot = heat.get(name);
      g.fillStyle = hot ? paint[ageBand(hot.newest, now)] : paint.dot;
      g.globalAlpha = (hot ? 1 : 0.62) * (country && country !== name ? 0.35 : 1);
      g.beginPath();
      const stride = moving && !hot && r < 250 && points.length > 100 ? 2 : 1;
      for (let i = 0; i < points.length; i += stride) {
        const [x, y, z] = this.turn(points[i]!);
        if (z < 0.03) continue;
        const [px, py] = [cx + x * r, cy - y * r];
        if (px < -5 || py < -5 || px > w + 5 || py > high + 5) continue;
        const s = size * (0.45 + 0.75 * z) * (hot ? 1.2 : 1);
        g.moveTo(px + s, py);
        g.arc(px, py, s, 0, 7);
        this.spots.push({ x: px, y: py, name });
      }
      g.fill();
    }
    g.globalAlpha = 1;
    // The coasts are the slowest to draw and the least missed while the globe turns.
    if (!moving) this.drawLines(g, COASTS, cx, cy, r, paint.dot, 0.55, 1);
    this.drawLines(g, BORDERS, cx, cy, r, this.zoom > 1.6 ? paint.ink : paint.night, this.zoom > 1.6 ? 0.45 : 0.9, 1.6);
    this.drawBeams(g, time, cx, cy, r, w);
  }

  /** Equirectangular map using the very same Natural Earth coordinates as
   * the globe. Draw each side of the dateline independently. */
  private drawMap(g: CanvasRenderingContext2D, w: number, height: number): void {
    const { places, country, now } = this.view;
    const { paint } = this;
    const stage = this.stage.getBoundingClientRect();
    const box = this.canvas.getBoundingClientRect();
    const width = Math.min(w - 12, (stage.height - 16) * 2);
    if (width <= 0) return;
    const unit = width / 3600;
    const cx = w / 2;
    const cy = stage.top - box.top + stage.height / 2 + 100 * unit;
    const heat = new Map(places.map((p) => [p.name, p]));
    const radius = Math.max(0.7, 5 * unit);
    for (const [name, , dots] of shapes.countries) {
      const place = heat.get(name);
      g.fillStyle = place ? paint[ageBand(place.newest, now)] : paint.dot;
      g.globalAlpha = country && country !== name ? 0.23 : place ? 0.95 : 0.45;
      g.beginPath();
      for (let i = 0; i < dots.length; i += 2) {
        const x = cx + dots[i]! * unit;
        const y = cy - dots[i + 1]! * unit;
        g.moveTo(x + radius, y);
        g.arc(x, y, radius, 0, Math.PI * 2);
        this.spots.push({ x, y, name });
      }
      g.fill();
    }
    g.strokeStyle = paint.dot;
    g.lineWidth = 0.85;
    g.globalAlpha = 0.8;
    g.beginPath();
    for (const line of [...shapes.coasts, ...shapes.borders]) {
      for (let i = 0; i < line.length; i += 2) {
        const x = cx + line[i]! * unit;
        const y = cy - line[i + 1]! * unit;
        if (!i || Math.abs(line[i]! - line[i - 2]!) > 1800) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
    }
    g.stroke();
    const most = Math.max(1, places[0]?.outlets ?? 1);
    g.globalAlpha = 1;
    const labels: { x: number; y: number; width: number }[] = [];
    for (const place of places) {
      const middle = middles.get(place.name);
      if (!middle) continue;
      const x = cx + middle[0] * unit * 10;
      const y = cy - middle[1] * unit * 10;
      const r = 2 + Math.sqrt(place.outlets / most) * Math.min(16, width / 50);
      g.globalAlpha = country && country !== place.name ? 0.4 : 1;
      g.strokeStyle = paint.paper;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fillStyle = paint[ageBand(place.newest, now)];
      g.fill();
      g.stroke();
      this.spots.push({ x, y, name: place.name });
      if ((country && country !== place.name) || labels.length >= (w < NARROW ? 2 : 7)) continue;
      const label = `${place.name}  ${place.outlets}`;
      g.font = `600 ${w < NARROW ? 12 : 14}px ${getComputedStyle(document.body).fontFamily}`;
      const size = g.measureText(label).width;
      const left = Math.min(w - size - 6, Math.max(6, x - size / 2));
      const base = Math.max(18, Math.min(height - 6, y - r - 5));
      if (labels.some((l) => Math.abs(l.y - base) < 22 && l.x < left + size + 8 && l.x + l.width + 8 > left)) continue;
      labels.push({ x: left, y: base, width: size });
      g.lineWidth = 4;
      g.lineJoin = "round";
      g.textBaseline = "alphabetic";
      g.strokeText(label, left, base);
      g.fillStyle = paint.ink;
      g.fillText(label, left, base);
    }
    g.globalAlpha = 1;
  }

  private drawLines(g: CanvasRenderingContext2D, lines: Vector[][], cx: number, cy: number, r: number, color: string, alpha: number, width: number): void {
    g.strokeStyle = color;
    g.globalAlpha = alpha;
    g.lineWidth = width;
    g.lineJoin = "round";
    g.beginPath();
    for (const line of lines) {
      let drawing = false;
      for (const point of line) {
        const [x, y, z] = this.turn(point);
        if (z < 0.02) drawing = false;
        else if (drawing) g.lineTo(cx + x * r, cy - y * r);
        else {
          g.moveTo(cx + x * r, cy - y * r);
          drawing = true;
        }
      }
    }
    g.stroke();
    g.globalAlpha = 1;
  }

  /** The sphere, lit from where the sun is at the moment shown. */
  private drawBall(g: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
    const { paint } = this;
    const halo = g.createRadialGradient(cx, cy, r * 0.96, cx, cy, r * 1.16);
    halo.addColorStop(0, `${paint.rim}4d`);
    halo.addColorStop(1, `${paint.rim}00`);
    g.fillStyle = halo;
    g.beginPath();
    g.arc(cx, cy, r * 1.16, 0, 7);
    g.fill();

    const { lng, lat } = sunAt(this.view.now);
    const [sx, sy, sz] = this.turn(vector(lng, lat));
    const flat = Math.hypot(sx, sy) || 1;
    const [ux, uy] = [(sx / flat) * r, (-sy / flat) * r];
    const edge = Math.max(0.05, Math.min(0.95, 0.5 - sz / 2));
    const light = g.createLinearGradient(cx - ux, cy - uy, cx + ux, cy + uy);
    light.addColorStop(Math.max(0, edge - 0.22), paint.night);
    light.addColorStop(Math.min(1, edge + 0.3), paint.day);
    g.fillStyle = light;
    g.beginPath();
    g.arc(cx, cy, r, 0, 7);
    g.fill();
    const air = g.createRadialGradient(cx, cy, r * 0.76, cx, cy, r);
    air.addColorStop(0, `${paint.rim}00`);
    air.addColorStop(0.95, `${paint.rim}22`);
    air.addColorStop(1, `${paint.rim}66`);
    g.fillStyle = air;
    g.fill();
    g.strokeStyle = `${paint.rim}80`;
    g.lineWidth = 0.8;
    g.stroke();
  }

  private drawBeams(g: CanvasRenderingContext2D, time: number, cx: number, cy: number, r: number, w: number): void {
    const { paint } = this;
    const { places, now, country, playing } = this.view;
    const most = Math.max(1, ...places.map((p) => p.outlets));
    const width = Math.max(4, Math.min(9, r * 0.02));
    const box = this.stage.getBoundingClientRect();
    const outer = this.canvas.getBoundingClientRect();
    const ceiling = box.top - outer.top + 12;
    const beams = places
      .map((p) => {
        const [x, y, z] = this.turn(positionOf(p.name));
        const [bx, by] = [cx + x * r, cy - y * r];
        const height = r * (0.03 + 0.42 * (p.outlets / most));
        return { ...p, z, x: bx, y: by, top: Math.min(by, Math.max(ceiling, by - height)) };
      })
      .filter((p) => p.z > 0.04)
      .sort((a, b) => a.z - b.z);
    g.lineCap = "round";
    for (const p of beams) {
      const color = paint[ageBand(p.newest, now)];
      const alpha = country && country !== p.name ? 0.35 : 1;
      if (this.joined(p)) {
        const wave = playing && !stillness.matches ? (time / 700) % 1 : 0.55;
        g.strokeStyle = color;
        g.lineWidth = 2;
        g.globalAlpha = alpha * (1 - wave * 0.8);
        g.beginPath();
        g.arc(p.x, p.y, 6 + wave * r * 0.09, 0, 7);
        g.stroke();
      }
      g.globalAlpha = alpha;
      const fade = g.createLinearGradient(p.x, p.y, p.x, p.top);
      fade.addColorStop(0, `${color}99`);
      fade.addColorStop(1, color);
      for (const [stroke, line] of [[paint.paper, width + 4], [fade, width]] as const) {
        g.strokeStyle = stroke;
        g.lineWidth = line;
        g.beginPath();
        g.moveTo(p.x, p.y);
        g.lineTo(p.x, p.top);
        g.stroke();
      }
      g.fillStyle = color;
      g.beginPath();
      g.arc(p.x, p.top, width * 1.15, 0, 7);
      g.fill();
      for (let y = p.top; y <= p.y; y += 10) this.spots.push({ x: p.x, y, name: p.name });
    }
    g.globalAlpha = 1;

    // Name the largest that have room.
    const taken: { x: number; y: number; wide: number }[] = [];
    const left = Math.max(0, box.left - outer.left - 28) + 8;
    const right = Math.min(w, box.right - outer.left + 28) - 10;
    g.font = `550 ${w < 440 ? 12 : 14}px ${getComputedStyle(document.body).fontFamily}`;
    g.textBaseline = "middle";
    g.lineJoin = "round";
    for (const p of beams.filter((b) => b.z > 0.25).sort((a, b) => b.outlets - a.outlets)) {
      if (taken.length >= (w <= NARROW ? 3 : 6)) break;
      const text = `${p.name}  ${p.outlets.toLocaleString()}`;
      const wide = g.measureText(text).width;
      const y = p.top;
      if (y < ceiling || y > box.bottom - outer.top - 9) continue;
      // Try both sides of the beam. Leave the expand button unobscured.
      const bound = !this.zooms && y < ceiling + 32 ? right - 38 : right;
      const x = [p.x + 11, p.x - wide - 11].find((start) =>
        start >= left && start + wide <= bound &&
        !taken.some((t) => start < t.x + t.wide + 8 && start + wide + 8 > t.x && Math.abs(y - t.y) < 22));
      if (x === undefined) continue;
      taken.push({ x, y, wide });
      g.strokeStyle = paint.paper;
      g.lineWidth = 5;
      g.strokeText(text, x, y);
      g.fillStyle = paint.ink;
      g.fillText(text, x, y);
    }
  }

  // ---- Pointer -------------------------------------------------------------

  private countryAt(event: PointerEvent): string | null {
    const box = this.canvas.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    let nearest = 16 ** 2;
    let found: string | null = null;
    for (const spot of this.spots) {
      const distance = (spot.x - x) ** 2 + (spot.y - y) ** 2;
      // Beams come last and stand in front of the land.
      if (distance <= nearest) [nearest, found] = [distance, spot.name];
    }
    return found && findCountry(found) ? found : null;
  }

  private listen(): void {
    const { canvas, pointers } = this;
    let start = { x: 0, y: 0, lng: 0, lat: 0, apart: 0, zoom: 1 };
    const begin = (): void => {
      const [a, b] = [...pointers.values()];
      if (!a) return;
      start = { ...a, lng: this.lng, lat: this.lat, apart: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0, zoom: this.zoom };
    };
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      if (pointers.size === 0) this.moved = false;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      this.spin = 0;
      begin();
    });
    canvas.addEventListener("pointermove", (event) => {
      const held = pointers.get(event.pointerId);
      if (!held) return this.showTip(event);
      [held.x, held.y] = [event.clientX, event.clientY];
      const [a, b] = [...pointers.values()];
      if (!a) return;
      if (Math.hypot(a.x - start.x, a.y - start.y) > 5 || b) this.moved = true;
      if (!this.moved || this.flat) return;
      this.tip.hidden = true;
      this.setFree(true);
      if (b && start.apart > 0) this.zoomTo(start.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / start.apart));
      const degrees = 57 / Math.max(40, this.place().radius * this.zoom);
      const to = start.lng - (a.x - start.x) * degrees;
      this.spin = Math.max(-6, Math.min(6, ((to - this.lng + 540) % 360) - 180));
      this.lng = to;
      this.lat = Math.max(-75, Math.min(75, start.lat + (a.y - start.y) * degrees));
      this.wake();
    });
    canvas.addEventListener("pointerup", (event) => {
      if (!pointers.delete(event.pointerId)) return;
      if (pointers.size > 0) return begin();
      if (!this.moved) this.onSelect(this.countryAt(event));
      this.wake();
    });
    canvas.addEventListener("pointercancel", (event) => {
      pointers.delete(event.pointerId);
      begin();
      this.wake();
    });
    canvas.addEventListener("pointerleave", () => (this.tip.hidden = true));
    canvas.addEventListener(
      "wheel",
      (event) => {
        if (!this.zooms || this.flat) return;
        event.preventDefault();
        this.setFree(true);
        this.zoomTo(this.zoom * Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.03 : 0.0015)));
        this.wake();
      },
      { passive: false },
    );
  }

  private zoomTo(zoom: number): void {
    this.zoom = Math.max(1, Math.min(MAX_ZOOM, zoom));
  }

  private showTip(event: PointerEvent): void {
    const name = event.pointerType === "touch" ? null : this.countryAt(event);
    this.canvas.style.cursor = name ? "pointer" : "";
    this.tip.hidden = name === null;
    if (name === null) return;
    const place = this.view.places.find((p) => p.name === name);
    this.tip.replaceChildren(
      h("strong", null, name),
      place ? `${plural(place.outlets, "outlet")}, ${plural(place.reports, "report")}, latest at ${this.view.when(place.newest)}` : "No reports",
    );
    const box = this.canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(event.clientX - box.left + 16, box.width - this.tip.offsetWidth - 8));
    const y = Math.min(event.clientY - box.top + 18, box.height - this.tip.offsetHeight);
    this.tip.style.translate = `${x}px ${y}px`;
  }
}

function describe(places: Place[]): string {
  if (places.length === 0) return "Globe, with no reports";
  const top = places.slice(0, 5).map((p) => `${p.name} ${p.outlets}`);
  return `Globe showing outlets from ${plural(places.length, "country", "countries")}: ${top.join(", ")}${places.length > 5 ? " and others" : ""}`;
}
