// Works out the dots that draw the land on the globe. The build runs this once,
// so the browser gets a short list of points and not the outlines themselves.
import { readFile } from "node:fs/promises";
import type { Position } from "geojson";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import { findCountry } from "../src/shared/countries.ts";

/** A country and its dots: longitude and latitude in turn, in tenths of a degree. */
export type Land = [country: string, dots: number[]];

/** Degrees between dots. */
const GAP = 1.55;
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

export async function landDots(): Promise<Land[]> {
  const file = new URL("../node_modules/world-atlas/countries-110m.json", import.meta.url);
  const world = JSON.parse(await readFile(file, "utf8")) as Topology<{ countries: GeometryCollection<{ name: string }> }>;
  const shapes = feature(world, world.objects.countries).features.flatMap(({ geometry, properties: { name } }) => {
    if (name === "Antarctica" || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) return [];
    const polygons = (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates).map((p) => p.map(unwrap));
    const points = polygons.flat(2);
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    return [
      {
        name: findCountry(NAMES[name] ?? name)?.name ?? name,
        polygons,
        west: Math.min(...xs), east: Math.max(...xs), south: Math.min(...ys), north: Math.max(...ys),
        dots: [] as number[],
      },
    ];
  });
  const owner = (lng: number, lat: number): { dots: number[] } | undefined =>
    shapes.find((s) =>
      [lng, lng + 360, lng - 360].some(
        (x) =>
          x >= s.west && x <= s.east && lat >= s.south && lat <= s.north &&
          s.polygons.some(([outer = [], ...holes]) => inside(x, lat, outer) && !holes.some((hole) => inside(x, lat, hole))),
      ),
    );

  for (let lat = -56, row = 0; lat < 83; lat += GAP, row++) {
    // Fewer dots towards the poles, so that they are evenly spaced. Every other row is offset.
    const count = Math.max(1, Math.round((360 * Math.cos((lat * Math.PI) / 180)) / GAP));
    for (let i = 0; i < count; i++) {
      const lng = -180 + ((i + (row % 2) / 2) * 360) / count;
      owner(lng, lat)?.dots.push(Math.round(lng * 10), Math.round(lat * 10));
    }
  }
  return shapes.filter((s) => s.dots.length > 0).map((s) => [s.name, s.dots]);
}
