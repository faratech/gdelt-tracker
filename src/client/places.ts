import { findCountry } from "../shared/countries.ts";
import { HOUR } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";

export interface Place {
  name: string;
  count: number;
  /** When its newest report was seen. */
  newest: number;
}

export type Vector = readonly [x: number, y: number, z: number];

export const RAD = Math.PI / 180;
/** Degrees the globe tips, so that a story sits a little above the middle. */
const TIP = 6;
/** The middle of each country, from the map. A capital can be far from most of its country. */
export const middles = new Map<string, readonly [lng: number, lat: number]>();

export const vector = (lng: number, lat: number): Vector => [
  Math.cos(lat * RAD) * Math.sin(lng * RAD),
  Math.sin(lat * RAD),
  Math.cos(lat * RAD) * Math.cos(lng * RAD),
];

/** Where the sun is overhead. */
export function sunAt(time: number): { lng: number; lat: number } {
  const date = new Date(time);
  const day = (time - Date.UTC(date.getUTCFullYear(), 0, 1)) / (24 * HOUR);
  const hours = date.getUTCHours() + date.getUTCMinutes() / 60;
  return { lng: 180 - hours * 15, lat: -23.44 * Math.cos(((day + 10) / 365) * 2 * Math.PI) };
}

/** Group reports by the countries that can be drawn, largest first. */
export function toPlaces(articles: Article[]): { places: Place[]; unplaced: number } {
  const places = new Map<string, Place>();
  let unplaced = 0;
  for (const { country, seenAt } of articles) {
    const name = findCountry(country)?.name;
    if (!name) {
      unplaced++;
      continue;
    }
    const place = places.get(name) ?? { name, count: 0, newest: 0 };
    place.count++;
    place.newest = Math.max(place.newest, seenAt ?? 0);
    places.set(name, place);
  }
  return { places: [...places.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)), unplaced };
}

export function positionOf(name: string): Vector {
  const middle = middles.get(name);
  if (middle) return vector(...middle);
  const [lat, lng] = findCountry(name)?.position ?? [0, 0];
  return vector(lng, lat);
}

/** The middle of some places, as the point to face. */
export function middleOf(places: Place[]): { lng: number; lat: number } | null {
  const sum = [0, 0, 0] as [number, number, number];
  for (const { name, count } of places) {
    const [x, y, z] = positionOf(name);
    sum[0] += x * count;
    sum[1] += y * count;
    sum[2] += z * count;
  }
  const [x, y, z] = sum;
  if (Math.hypot(x, y, z) < 1e-6) return null;
  return { lng: Math.atan2(x, z) / RAD, lat: Math.max(-22, Math.min(24, Math.atan2(y, Math.hypot(x, z)) / RAD - TIP)) };
}
