import { gunzipSync, gzipSync } from "node:zlib";
import { findCountry } from "../shared/countries.ts";
import { DAY, HOUR, MINUTE } from "../shared/time.ts";
import { httpUrl, isPlaceless, tidyTitle, withoutOutlet } from "./gdelt.ts";
import { tidySummary, withoutRepeats } from "./summary.ts";
import { isDamaged, QUARTER, type Entry, type Store } from "./store.ts";

const FILES = "https://data.gdeltproject.org/gdeltv3/gal/";
const OUTLETS =
  "https://data.gdeltproject.org/blog/2018-news-outlets-by-country-may2018-update/MASTER-GDELTDOMAINSBYCOUNTRY-MAY2018.TXT";

/** Usual release times. The RSS feed can announce additional minutes. */
const FILE_MINUTES = [1, 2];
// Early misses on the public endpoint can be cached for an hour.
// Wait briefly for an announcement and retry beyond that negative cache.
const GRACE = 4 * MINUTE;
const LATE_MS = HOUR + 10 * MINUTE;
export const POLL_MS = 2 * MINUTE;
const DOWNLOADS = 6;
/** The home page needs this much. Searches wait for it at the first start, but not for the rest. */
const FIRST_MS = 12 * HOUR;
/** How often progress is reported while loading. */
const REPORT_MS = 5_000;

/** Read just the channel timestamp. RSS items, links, and arbitrary
 * locations from the feed are never used as download targets. */
export async function announcedFile(now = Date.now(), request = fetch): Promise<number | null> {
  try {
    const max = 2048;
    const response = await request(FILES + "feed.rss", {
      headers: { Range: `bytes=0-${max - 1}` }, redirect: "error", signal: AbortSignal.timeout(3000),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body.getReader();
    let prefix = "";
    try {
      while (prefix.length < max && !prefix.includes("</lastBuildDate>")) {
        const { value, done } = await reader.read();
        if (done) break;
        prefix += Buffer.from(value.subarray(0, max - prefix.length)).toString("latin1");
      }
    } finally {
      await reader.cancel();
    }
    const date = /<lastBuildDate>([^<]{8,60})<\/lastBuildDate>/iu.exec(prefix.split("<item", 1)[0] ?? "")?.[1];
    const at = date ? Date.parse(date) : NaN;
    return at % MINUTE === 0 && at <= now && at > now - HOUR ? at : null;
  } catch {
    return null;
  }
}

/** Fetch a file, or null if it does not exist. */
export type GetFile = (url: string) => Promise<Buffer | null>;

export interface Status {
  /** When GDELT was last asked for new files. */
  updatedAt: number;
  /** Everything since this time is held. */
  coveredFrom: number;
  /** New articles were added. */
  added: boolean;
  latestFile?: number | null;
}

/** Copies GDELT's article lists into a store. Unlike GDELT's search, these files are not rationed. */
export class Updater {
  private readonly store: Store;
  private readonly days: number;
  private readonly report: (status: Status) => void;
  private readonly getFile: GetFile;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private outlets: Map<string, string> | null = null;
  private readonly announced = new Set<number>();

  constructor(
    store: Store,
    days: number,
    report: (status: Status) => void,
    getFile: GetFile = download,
    now = Date.now,
    log = (message: string) => console.error(message),
  ) {
    [this.store, this.days, this.report, this.getFile, this.now, this.log] = [store, days, report, getFile, now, log];
  }

  /** Fetch files not held yet, newest first, and drop those that are too old. */
  async update(latest: number | null = null): Promise<void> {
    await this.loadOutlets();
    const now = this.now();
    const oldest = now - this.days * DAY - QUARTER;
    this.store.dropBefore(oldest);

    const held = this.store.files();
    if (latest && latest % MINUTE === 0 && latest <= now && latest > now - HOUR) this.announced.add(latest);
    for (const at of this.announced) if (held.has(at) || now - at > LATE_MS + POLL_MS) this.announced.delete(at);
    const wanted = new Set(this.announced);
    const ready = Math.max(now - GRACE, ...this.announced);
    for (let quarter = Math.floor(now / QUARTER) * QUARTER; quarter >= oldest; quarter -= QUARTER) {
      for (const minute of FILE_MINUTES) {
        const time = quarter + minute * MINUTE;
        if (time >= oldest && time <= ready && !held.has(time)) wanted.add(time);
      }
    }
    // Times still to come in, apart from the newest, which are often late.
    const times = [...wanted].sort((a, b) => b - a);
    const open = new Set(times.filter((time) => now - time > LATE_MS));
    let added = false;
    let reportedAt = -Infinity;
    const report = (): void => {
      let gap = -Infinity;
      for (const time of open) if (time > gap) gap = time;
      this.report({ updatedAt: this.now(), latestFile: this.store.latestFile(), coveredFrom: gap === -Infinity ? oldest : Math.floor(gap / QUARTER) * QUARTER + QUARTER, added });
      [added, reportedAt] = [false, performance.now()];
    };

    let failure: unknown = null;
    const fetchAll = async (times: number[]): Promise<void> => {
      const queue = times.values();
      await Promise.all(
        Array.from({ length: DOWNLOADS }, async () => {
          for (const time of queue) {
            try {
              const file = await this.getFile(`${FILES}${stamp(time)}.gal.json.gz`);
              if (file) {
                this.store.add(time, this.read(file, time));
                added = true;
              } else if (now - time > LATE_MS) this.store.add(time, null);
              open.delete(time);
            } catch (error) {
              if (isDamaged(error)) throw error;
              // It is asked for again at the next update.
              failure = error;
            }
            if (reportedAt > 0 && performance.now() - reportedAt > REPORT_MS) report();
          }
        }),
      );
    };
    await fetchAll(times.filter((time) => time > now - FIRST_MS));
    report();
    const rest = times.filter((time) => time <= now - FIRST_MS);
    if (rest.length > 0) {
      await fetchAll(rest);
      report();
    }
    if (failure) this.log(`Article files could not all be read: ${failure instanceof Error ? failure.message : failure}`);
  }

  /** Which country each outlet publishes from, by its domain. The list does not change, so it is fetched once. */
  private async loadOutlets(): Promise<void> {
    if (this.outlets) return;
    try {
      const kept = this.store.note("outlets");
      const file = kept ? gunzipSync(kept) : await this.getFile(OUTLETS);
      if (!file) throw new Error("the list is gone");
      const outlets = new Map<string, string>();
      for (const line of file.toString("utf8").split("\n")) {
        const [domain, , name] = line.split("\t");
        const country = findCountry(name);
        if (domain && country) outlets.set(domain, country.name);
      }
      if (!kept) this.store.setNote("outlets", gzipSync(file));
      this.outlets = outlets;
    } catch (error) {
      this.log(`The list of outlets could not be read: ${error instanceof Error ? error.message : error}`);
    }
  }

  private read(file: Buffer, at: number): Entry[] {
    const entries: Entry[] = [];
    for (const line of gunzipSync(file).toString("utf8").split("\n")) {
      let raw: Record<string, unknown>;
      try {
        raw = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const url = httpUrl(raw.url);
      const full = tidyTitle(field(raw.title));
      if (!url || !full) continue;
      const domain = field(raw.domain) || new URL(url).hostname;
      const title = withoutOutlet(full, domain);
      // GAL falls back to the file timestamp when it has no publication
      // date. Never give future or malformed dates a freshness boost.
      const date = field(raw.date);
      const publishedAt = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/u.test(date) ? Date.parse(date) : NaN;
      entries.push({
        ...(publishedAt > 0 && publishedAt < at && { publishedAt }),
        url,
        title,
        summary: tidySummary(field(raw.desc), full),
        image: httpUrl(raw.image),
        domain,
        language: languageName(field(raw.lang)),
        country: isPlaceless(url) ? "" : countryOf(domain, this.outlets ?? new Map()),
      });
    }
    return withoutRepeats(entries);
  }
}

const field = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

const languages = new Intl.DisplayNames("en", { type: "language" });

function languageName(code: string): string {
  // GDELT's search does not tell the two kinds of Chinese apart.
  if (code.startsWith("zh")) return "Chinese";
  try {
    return code === "" || code === "un" ? "" : (languages.of(code) ?? "");
  } catch {
    return "";
  }
}

const regions = new Intl.DisplayNames("en", { type: "region" });
/** Country domains mostly used for something else. */
const GENERIC = new Set(["ai", "am", "cc", "co", "fm", "gg", "io", "la", "ly", "me", "to", "tv", "ws"]);

/** Look an outlet up by its domain, then its parent domain, then its country ending. */
export function countryOf(domain: string, outlets: ReadonlyMap<string, string>): string {
  for (let name = domain; name.includes("."); name = name.slice(name.indexOf(".") + 1)) {
    const country = outlets.get(name);
    if (country) return country;
  }
  const ending = domain.slice(domain.lastIndexOf(".") + 1);
  if (ending.length !== 2 || GENERIC.has(ending)) return "";
  try {
    return findCountry(regions.of(ending === "uk" ? "GB" : ending.toUpperCase()))?.name ?? "";
  } catch {
    return "";
  }
}

const stamp = (time: number): string => new Date(time).toISOString().replace(/[-:T]/g, "").slice(0, 14);

const download: GetFile = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (response.ok) return Buffer.from(await response.arrayBuffer());
  await response.body?.cancel();
  if (response.status === 404) return null;
  throw new Error(`HTTP ${response.status}`);
};
