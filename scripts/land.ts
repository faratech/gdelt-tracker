// Works out the dots and lines that draw the land on the globe. The build runs
// this once, so the browser gets short lists of points and not a whole atlas.
import { readFile } from "node:fs/promises";
import type { Position } from "geojson";
import { feature, mesh } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import { COUNTRIES, findCountry } from "../src/shared/countries.ts";

export interface Globe {
  /** Each country's middle, and its dots: longitude and latitude in turn, in tenths of a degree. */
  countries: [name: string, middle: [lng: number, lat: number], dots: number[]][];
  /** Coasts, and borders between countries, in the same form. */
  coasts: number[][];
  borders: number[][];
}

/** Degrees between dots. */
const GAP = 1.15;
/** The same for countries that would get only a few. */
const SMALL_GAP = 0.7;
const FEW = 8;
/** How far a simplified line may stray, in degrees. */
const STRAY = 0.13;
/** Natural Earth shortens some names. */
const NAMES: Record<string, string> = {
  "United States of America": "United States",
  "Dem. Rep. Congo": "Democratic Republic of the Congo",
  "Bosnia and Herz.": "Bosnia and Herzegovina",
  "Dominican Rep.": "Dominican Republic",
  "Central African Rep.": "Central African Republic",
  "S. Sudan": "South Sudan",
  "Eq. Guinea": "Equatorial Guinea",
  "Solomon Is.": "Solomon Islands",
  "Timor-Leste": "East Timor",
  "Cabo Verde": "Cape Verde",
  "W. Sahara": "Western Sahara",
  "Falkland Is.": "Falkland Islands",
  "Faeroe Is.": "Faroe Islands",
  "Cayman Is.": "Cayman Islands",
  "Cook Is.": "Cook Islands",
  "Marshall Is.": "Marshall Islands",
  "N. Mariana Is.": "Northern Mariana Islands",
  "Turks and Caicos Is.": "Turks and Caicos Islands",
  "British Virgin Is.": "British Virgin Islands",
  "U.S. Virgin Is.": "Virgin Islands",
  "Antigua and Barb.": "Antigua and Barbuda",
  "St. Kitts and Nevis": "Saint Kitts and Nevis",
  "St. Vin. and Gren.": "Saint Vincent and the Grenadines",
  "St. Pierre and Miquelon": "Saint Pierre and Miquelon",
  "Wallis and Futuna Is.": "Wallis and Futuna",
  "St-Martin": "Saint Martin",
  "Fr. Polynesia": "French Polynesia",
  Macao: "Macau",
  Vatican: "Vatican City",
};

type Ring = [number, number][];

/** Some outlines jump from 180 to -180 degrees. Let them run on past the edge. */
function unwrap(line: Position[]): Ring {
  let shift = 0;
  let previous: number | undefined;
  return line.map(([lng = 0, lat = 0]) => {
    if (previous !== undefined && Math.abs(lng - previous) > 180) shift += lng < previous ? 360 : -360;
    previous = lng;
    return [lng + shift, lat];
  });
}

function inside(x: number, y: number, ring: Ring): boolean {
  let within = false;
  let [px, py] = ring.at(-1) ?? [0, 0];
  for (const [rx, ry] of ring) {
    if (ry > y !== py > y && x < ((px - rx) * (y - ry)) / (py - ry) + rx) within = !within;
    [px, py] = [rx, ry];
  }
  return within;
}

/** Drop points that hardly change a line (Douglas and Peucker's method). */
function simplify(line: Ring): Ring {
  const [first, last] = [line[0], line.at(-1)];
  if (!first || !last || line.length < 3) return line;
  const [dx, dy] = [last[0] - first[0], last[1] - first[1]];
  const length = Math.hypot(dx, dy);
  let far = 0;
  let at = 0;
  line.forEach(([x, y], i) => {
    const off = length === 0 ? Math.hypot(x - first[0], y - first[1]) : Math.abs(dx * (y - first[1]) - dy * (x - first[0])) / length;
    if (off > far) [far, at] = [off, i];
  });
  return far <= STRAY ? [first, last] : [...simplify(line.slice(0, at + 1)).slice(0, -1), ...simplify(line.slice(at))];
}

const tenths = (points: Ring): number[] => points.flatMap(([lng, lat]) => [Math.round(lng * 10), Math.round(lat * 10)]);
const areaOf = (ring: Ring): number =>
  Math.abs(ring.reduce((sum, [x, y], i) => { const [nx, ny] = ring[(i + 1) % ring.length] ?? [x, y]; return sum + x * ny - nx * y; }, 0) / 2);
const averageOf = (points: Ring): [number, number] => [
  points.reduce((sum, [x]) => sum + x, 0) / points.length,
  points.reduce((sum, [, y]) => sum + y, 0) / points.length,
];

interface Part {
  owner: string;
  rings: Ring[];
  area: number;
  west: number;
  east: number;
  south: number;
  north: number;
  dots: Ring;
}

const contains = (part: Part, lng: number, lat: number): boolean =>
  lat >= part.south && lat <= part.north &&
  [lng, lng + 360, lng - 360].some((x) => {
    const [outer = [], ...holes] = part.rings;
    return x >= part.west && x <= part.east && inside(x, lat, outer) && !holes.some((hole) => inside(x, lat, hole));
  });

export async function globeShapes(): Promise<Globe> {
  const file = new URL("../node_modules/world-atlas/countries-50m.json", import.meta.url);
  const world = JSON.parse(await readFile(file, "utf8")) as Topology<{ countries: GeometryCollection<{ name: string }> }>;
  const { countries } = world.objects;
  const parts = feature(world, countries).features.flatMap(({ geometry, properties: { name } }) => {
    if (name === "Antarctica" || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) return [];
    const owner = findCountry(NAMES[name] ?? name)?.name ?? name;
    return (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates).map((polygon): Part => {
      const rings = polygon.map(unwrap);
      const outer = rings[0] ?? [];
      const [xs, ys] = [outer.map(([x]) => x), outer.map(([, y]) => y)];
      return { owner, rings, area: areaOf(outer), west: Math.min(...xs), east: Math.max(...xs), south: Math.min(...ys), north: Math.max(...ys), dots: [] };
    });
  });

  // The atlas draws places such as French Guiana as part of a country far away. Outlets there are listed apart.
  const drawn = new Set(parts.map((p) => p.owner));
  for (const { name, position: [lat, lng] } of COUNTRIES) {
    const part = drawn.has(name) ? undefined : parts.find((p) => contains(p, lng, lat));
    if (part && part.owner !== name && part.area < parts.reduce((most, p) => (p.owner === part.owner ? Math.max(most, p.area) : most), 0)) part.owner = name;
  }

  for (let lat = -56, row = 0; lat < 83.7; lat += GAP, row++) {
    // Fewer dots towards the poles, so that they are evenly spaced. Every other row is offset.
    const count = Math.max(1, Math.round((360 * Math.cos((lat * Math.PI) / 180)) / GAP));
    for (let i = 0; i < count; i++) {
      const lng = -180 + ((i + (row % 2) / 2) * 360) / count;
      parts.find((p) => contains(p, lng, lat))?.dots.push([lng, lat]);
    }
  }
  for (const own of Map.groupBy(parts, (p) => p.owner).values()) {
    if (own.reduce((sum, p) => sum + p.dots.length, 0) >= FEW) continue;
    for (const part of own) {
      const finer: Ring = [];
      const step = SMALL_GAP / Math.cos((((part.south + part.north) / 2) * Math.PI) / 180);
      for (let lat = part.south + SMALL_GAP / 4; lat < part.north; lat += SMALL_GAP) {
        for (let lng = part.west + step / 4; lng < part.east; lng += step) if (contains(part, lng, lat)) finer.push([lng, lat]);
      }
      if (finer.length > part.dots.length) part.dots = finer;
    }
  }
  // Islands that fell between the dots.
  for (const part of parts) if (part.dots.length === 0 && part.area > 0.12) part.dots.push(averageOf(part.rings[0] ?? []));

  const owners = Map.groupBy(parts, (p) => p.owner);
  const list = [...owners].map(([name, own]): Globe["countries"][number] => {
    const largest = own.reduce((a, b) => (b.area > a.area ? b : a));
    const near = largest.dots.map(([x, y]): [number, number] => [x - Math.round((x - largest.west) / 360 - 0.5) * 360, y]);
    const middle = averageOf(near.length > 0 ? near : (largest.rings[0] ?? []));
    // The middle of a curved country can lie outside it, so take the dot closest to it.
    const [lng, lat] = near.reduce((a, b) => (apart(b, middle) < apart(a, middle) ? b : a), near[0] ?? middle);
    const dots = own.flatMap((p) => p.dots);
    return [name, [Math.round(lng * 10), Math.round(lat * 10)], tenths(dots.length > 0 ? dots : [[lng, lat]])];
  });
  // Some places are too small for the atlas.
  for (const { name, position: [lat, lng] } of COUNTRIES) if (!owners.has(name)) list.push([name, [Math.round(lng * 10), Math.round(lat * 10)], tenths([[lng, lat]])]);

  const lines = (filter: (a: object, b: object) => boolean, fewest: number): number[][] =>
    mesh(world, countries, filter).coordinates
      .map((line) => simplify(unwrap(line)))
      // Islets would only be specks.
      .filter((line) => line.length >= fewest)
      .map(tenths);
  const isAntarctica = (a: object): boolean => (a as { properties?: { name?: string } }).properties?.name === "Antarctica";
  return { countries: list, coasts: lines((a, b) => a === b && !isAntarctica(a), 4), borders: lines((a, b) => a !== b, 2) };
}

const apart = (a: readonly number[] = [], b: readonly number[] = []): number => Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0));
