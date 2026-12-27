import { DatabaseSync } from "node:sqlite";
import { findCountry } from "../shared/countries.ts";
import { toIndexed, toMatch } from "./match.ts";
import type { Get } from "./httpGet.ts";
import { DAY, parseSeenDate, TIMESPANS, isTimespan } from "../shared/time.ts";

interface RawArticle {
  title: string;
  seendate: string;
  sourcecountry: string;
}

/**
 * Stand in for GDELT using a recorded reply, for tests and offline work. Dates
 * are shifted once at startup so polling cannot create new reports. The
 * recording is of a search for "earthquake"; other searches look for their words
 * in its headlines. "fail" fails and "xy" is refused, to show those states.
 */
export function fixtureGet(json: string, headlinesOnly = false): Get {
  const recorded = (JSON.parse(json) as { articles: RawArticle[] }).articles;
  const newest = Math.max(...recorded.map((a) => parseSeenDate(a.seendate) ?? 0));
  const shift = Date.now() - 5 * 60_000 - newest;
  // The recording came from a full-text search for "earthquake". Some
  // matches have a different headline, especially in other languages.
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE VIRTUAL TABLE sample USING fts5(headline, topic)");
  const add = db.prepare("INSERT INTO sample(rowid, headline, topic) VALUES (?, ?, ?)");
  recorded.forEach((a, i) => add.run(i + 1, toIndexed(a.title), headlinesOnly ? "" : "earthquake"));
  const select = db.prepare("SELECT rowid FROM sample WHERE sample MATCH ?");

  return async ({ searchParams: params }) => {
    const query = params.get("query") ?? "";
    if (/^"?fail\b/.test(query)) return { status: 404, body: "" };
    if (/^"?xy\b/.test(query)) return { status: 200, body: "The specified phrase is too short." };

    const match = toMatch(query.replace(/\s+sourcecountry:\w+$/, ""));
    const found = new Set(match ? select.all(match).map((row) => row.rowid) : []);
    const now = Date.now();
    const timespan = params.get("timespan");
    const span = isTimespan(timespan) ? TIMESPANS[timespan].ms : DAY;
    const code = /sourcecountry:(\w+)/.exec(query)?.[1];
    const articles = recorded
      .filter((_, i) => found.has(i + 1))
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
