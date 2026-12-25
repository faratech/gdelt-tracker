export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const TIMESPANS = {
  "1h": { ms: HOUR, label: "1h", description: "last hour" },
  "6h": { ms: 6 * HOUR, label: "6h", description: "last 6 hours" },
  "24h": { ms: DAY, label: "24h", description: "last 24 hours" },
  "3d": { ms: 3 * DAY, label: "3d", description: "last 3 days" },
  "7d": { ms: 7 * DAY, label: "7d", description: "last 7 days" },
} as const;

export type Timespan = keyof typeof TIMESPANS;
export const DEFAULT_TIMESPAN: Timespan = "24h";

export function isTimespan(value: unknown): value is Timespan {
  return typeof value === "string" && Object.hasOwn(TIMESPANS, value);
}

/** Parse GDELT's "20250131T154500Z" timestamps. */
export function parseSeenDate(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})(\d{2})(\d{2})T?(\d{2})(\d{2})(\d{2})Z?$/.exec(value);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : time;
}

/** Age bands shared by the map, the time strip and the feed. */
export type AgeBand = "new" | "recent" | "older";

export function ageBand(seenAt: number | null, now: number): AgeBand {
  if (seenAt === null) return "older";
  const age = now - seenAt;
  if (age < HOUR) return "new";
  if (age < 6 * HOUR) return "recent";
  return "older";
}

export function formatAge(seenAt: number | null, now: number): string {
  if (seenAt === null) return "Unknown time";
  // GDELT rounds to 15 minutes, so an article can appear slightly in the future.
  const minutes = Math.max(0, Math.floor((now - seenAt) / MINUTE));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}
