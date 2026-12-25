import { findCountry } from "../shared/countries.ts";
import { HOUR } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";

export interface Place {
  name: string;
  outlets: number;
  reports: number;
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

/**
 * Group reports by the countries that can be drawn, those with the most outlets
 * first. A single site can post hundreds of times, which is not wide coverage.
 */
export function toPlaces(articles: Article[]): { places: Place[]; unplaced: number } {
  const places = new Map<string, Place>();
  const known = new Set<string>();
  let unplaced = 0;
  for (const { country, domain, seenAt } of articles) {
    const name = findCountry(country)?.name;
    if (!name) {
      unplaced++;
      continue;
    }
    const place = places.get(name) ?? { name, outlets: 0, reports: 0, newest: 0 };
    place.reports++;
    const outlet = `${name} ${domain}`;
    if (!known.has(outlet)) place.outlets++;
    known.add(outlet);
    place.newest = Math.max(place.newest, seenAt ?? 0);
    places.set(name, place);
  }
  return { places: [...places.values()].sort((a, b) => b.outlets - a.outlets || b.reports - a.reports || a.name.localeCompare(b.name)), unplaced };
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
  for (const { name, outlets } of places) {
    const [x, y, z] = positionOf(name);
    sum[0] += x * outlets;
    sum[1] += y * outlets;
    sum[2] += z * outlets;
  }
  const [x, y, z] = sum;
  if (Math.hypot(x, y, z) < 1e-6) return null;
  return { lng: Math.atan2(x, z) / RAD, lat: Math.max(-22, Math.min(24, Math.atan2(y, Math.hypot(x, z)) / RAD - TIP)) };
}
