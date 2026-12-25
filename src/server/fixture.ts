import { findCountry } from "../shared/countries.ts";
import { sought } from "../shared/query.ts";
import type { Get } from "./httpGet.ts";
import { DAY, parseSeenDate, TIMESPANS, isTimespan } from "../shared/time.ts";

interface RawArticle {
  title: string;
  seendate: string;
  sourcecountry: string;
}

/**
 * Stand in for GDELT using a recorded reply, for tests and offline work. Dates
 * are shifted so the newest recorded article is always a few minutes old. The
 * recording is of a search for "earthquake"; other searches look for their words
 * in its headlines. "fail" fails and "xy" is refused, to show those states.
 */
export function fixtureGet(json: string): Get {
  const recorded = (JSON.parse(json) as { articles: RawArticle[] }).articles;
  const newest = Math.max(...recorded.map((a) => parseSeenDate(a.seendate) ?? 0));

  return async ({ searchParams: params }) => {
    const query = params.get("query") ?? "";
    if (/^"?fail\b/.test(query)) return { status: 404, body: "" };
    if (/^"?xy\b/.test(query)) return { status: 200, body: "The specified phrase is too short." };

    const words = sought(query).map((word) => word.toLowerCase());
    const now = Date.now();
    const shift = now - 5 * 60_000 - newest;
    const timespan = params.get("timespan");
    const span = isTimespan(timespan) ? TIMESPANS[timespan].ms : DAY;
    const code = /sourcecountry:(\w+)/.exec(query)?.[1];
    const articles = recorded
      .filter((a) => words.every((word) => word === "earthquake" || a.title.toLowerCase().includes(word)))
      .filter((a) => !code || findCountry(a.sourcecountry)?.code === code)
      .map((a) => ({ ...a, time: (parseSeenDate(a.seendate) ?? 0) + shift }))
      .filter((a) => a.time >= now - span)
      .map(({ time, ...a }) => ({
        ...a,
        seendate: new Date(time).toISOString().replace(/[-:]|\.\d+/g, ""),
      }));
    return { status: 200, body: JSON.stringify({ articles }) };
  };
}
