import type { Position } from "geojson";
import L from "leaflet";
import { feature, mesh } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import worldUrl from "world-atlas/countries-50m.json";

type World = Topology<{ countries: GeometryCollection; land: GeometryCollection }>;

/**
 * Draw land and borders from Natural Earth outlines. The data is country-level,
 * so this replaces a tile service, which would need an API key.
 */
export async function drawWorld(map: L.Map): Promise<void> {
  const response = await fetch(worldUrl);
  if (!response.ok) throw new Error(`Map outlines: HTTP ${response.status}`);
  const world = (await response.json()) as World;

  const pane = map.createPane("world");
  pane.style.zIndex = "200";
  const renderer = L.svg({ pane: "world", padding: 0.5 });
  const common = { interactive: false, pane: "world", renderer };

  const land = feature(world, world.objects.land).features.flatMap(({ geometry }) => {
    if (geometry.type === "Polygon") return [geometry.coordinates];
    return geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  });
  const rings = land.flatMap((polygon) => {
    const flat = polygon.map((ring) => flatten(ring, true));
    return flat.some(crossesEdge) ? [flat, ...copies(flat)] : [flat];
  });
  L.polygon(rings, { ...common, className: "land" }).addTo(map);

  const borders = mesh(world, world.objects.countries, (a, b) => a !== b);
  L.polyline(borders.coordinates.map((line) => flatten(line, false)), { ...common, className: "borders" }).addTo(map);
}

type Line = L.LatLngTuple[];

/**
 * The outlines run around a globe, so some jump from 180 to -180 degrees. Undo
 * the jumps, which leaves those shapes hanging over the edge of the flat map.
 */
function flatten(line: Position[], closed: boolean): Line {
  let shift = 0;
  let previous: number | undefined;
  const flat = line.map(([lng = 0, lat = 0]): L.LatLngTuple => {
    if (previous !== undefined && Math.abs(lng - previous) > 180) shift += lng < previous ? 360 : -360;
    previous = lng;
    return [lat, lng + shift];
  });
  const first = flat[0];
  const last = flat.at(-1);
  if (closed && first && last && Math.abs(last[1] - first[1]) > 180) {
    // Antarctica circles the pole: close it along the bottom of the map.
    flat.push([-85, last[1]], [-85, first[1]]);
  }
  return flat;
}

const crossesEdge = (line: Line): boolean => line.some(([, lng]) => Math.abs(lng) > 180);

/** Repeat a shape one turn either way, so its overhang shows on the other side. */
const copies = (polygon: Line[]): Line[][] =>
  [-360, 360].map((turn) => polygon.map((line) => line.map(([lat, lng]) => [lat, lng + turn])));
