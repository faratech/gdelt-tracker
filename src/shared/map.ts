// What a map of the outlets reporting a story shows. The page draws it on a
// canvas, and the server as a picture for links that are shared.
import { findCountry } from "./countries.ts";
import { positionOf, RAD, toPlaces } from "./places.ts";
import { sectionsOf, type Section } from "./sections.ts";
import type { Story } from "./stories.ts";
import { HOUR } from "./time.ts";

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
export const PALE = "#ffffff";
export const YELLOW = "#ffd166";

/** Enough reports to tell a story's section. */
const ASKED = 40;

export function groundOf(story: Story): string {
  const sections = sectionsOf(story.articles.slice(0, ASKED));
  // Almost anything abroad counts as world, so another subject says more.
  return GROUNDS[sections.find((s) => s !== "world") ?? sections[0] ?? "none"];
}

export interface Spot {
  name: string;
  outlets: number;
  lng: number;
  lat: number;
  /** When it was first reported there. */
  start: number;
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
    return { name, outlets, lng: Math.atan2(x, z) / RAD, lat: Math.asin(y) / RAD, start: start(name) };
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

interface Frame {
  lng: number;
  lat: number;
  /** Degrees shown from top to bottom. */
  tall: number;
}

const apart = (a: number, b: number): number => ((a - b + 540) % 360) - 180;

/** The part of the world to show, for a picture this many times as wide as high. */
function frameOf(spots: Spot[], shape: number): Frame {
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
  // A long picture must not go around the world twice.
  const farthest = Math.min(FARTHEST, (350 * Math.cos(lat * RAD)) / shape);
  const tall = Math.min(farthest, wanted);
  if (wanted > farthest) {
    // They do not all fit, so face where most of the outlets are, and keep the first country in sight.
    const middle = (of: (s: Spot) => number): number => near.reduce((sum, s) => sum + of(s) * s.outlets, 0) / held;
    const edge = (tall * shape) / 2 / Math.cos(20 * RAD) - 25;
    const turn = Math.max(-edge, Math.min(edge, (middle((s) => apart(s.lng, first.lng)) + (west + east) / 2) / 2));
    return { lng: first.lng + turn, lat: Math.max(SOUTH + tall / 2, Math.min(NORTH - tall / 2, middle((s) => s.lat))), tall };
  }
  return { lng: first.lng + (west + east) / 2, lat: Math.max(SOUTH + tall / 2, Math.min(NORTH - tall / 2, lat)), tall };
}

export interface End extends Spot {
  x: number;
  y: number;
  /** The size of its dot. */
  r: number;
  /** The point that bends the line leading there. */
  bend: [x: number, y: number];
}

export interface Layout {
  /** Pixels for each degree. */
  unit: number;
  place: (lng: number, lat: number) => [x: number, y: number];
  first: Omit<End, "bend">;
  /** The other countries that get a line. */
  ends: End[];
}

/** Where everything goes on a picture of this size. */
export function layoutOf(spots: [Spot, ...Spot[]], wide: number, high: number): Layout {
  const { lng, lat, tall } = frameOf(spots, wide / high);
  const unit = high / tall;
  const across = unit * Math.cos(lat * RAD);
  const place = (x: number, y: number): [number, number] => [wide / 2 + apart(x, lng) * across, high / 2 - (y - lat) * unit];
  const most = Math.max(...spots.map((s) => s.outlets));
  const at = (spot: Spot): Layout["first"] => {
    const [x, y] = place(spot.lng, spot.lat);
    return { ...spot, x, y, r: 4 + 6 * Math.sqrt(spot.outlets / most) };
  };
  const [first, ...others] = [at(spots[0]), ...spots.slice(1, MAX_LINES + 1).map(at)] as const;
  const ends = others.map((end): End => {
    // Each line rises on its way, as a flight path does on a map.
    const rise = Math.min(high * 0.45, Math.hypot(end.x - first.x, end.y - first.y) * 0.28);
    return { ...end, bend: [(first.x + end.x) / 2, (first.y + end.y) / 2 - rise] };
  });
  return { unit, place, first, ends };
}

/** Most stories stay in one country and are picked up by a few outlets elsewhere. A map of that says nothing. */
const SPREAD = { countries: 8, times: 3, ms: HOUR, share: 0.5 };

/** Whether a story was taken up around the world, with no country having most of the outlets. */
export function spread(spots: Spot[]): boolean {
  const times = spots.map((s) => s.start).filter(Number.isFinite);
  const all = spots.reduce((sum, s) => sum + s.outlets, 0);
  if (Math.max(...spots.map((s) => s.outlets)) > all * SPREAD.share) return false;
  return spots.length >= SPREAD.countries && new Set(times).size >= SPREAD.times && Math.max(...times) - Math.min(...times) >= SPREAD.ms;
}
