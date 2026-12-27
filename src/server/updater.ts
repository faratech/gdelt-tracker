import { gunzipSync, gzipSync } from "node:zlib";
import { findCountry } from "../shared/countries.ts";
import { DAY, HOUR, MINUTE } from "../shared/time.ts";
import { announcement, download, type GetFile } from "./gdeltFiles.ts";
import { httpUrl, isPlaceless, tidyTitle, withoutOutlet } from "./gdelt.ts";
import { embeddedMetadata } from "./metadata.ts";
import { tidySummary, withoutRepeats } from "./summary.ts";
import { isDamaged, QUARTER, type Entry, type Store } from "./store.ts";

const FILES = "https://data.gdeltproject.org/gdeltv3/gal/";
const METADATA = "https://data.gdeltproject.org/gdeltv3/gemg/";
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
const REPAIR_BATCH = 12;
const REPAIR_LOG = "gal-rechecks";
/** The home page needs this much. Searches wait for it at the first start, but not for the rest. */
const FIRST_MS = 12 * HOUR;
/** How often progress is reported while loading. */
const REPORT_MS = 5_000;

/** Read just the channel timestamp. RSS items, links, and arbitrary
 * locations from the feed are never used as download targets. */
export async function announcedFile(now = Date.now(), request = fetch): Promise<number | null> {
  try {
    const prefix = await announcement(FILES + "feed.rss", request);
    const date = /<lastBuildDate>([^<]{8,60})<\/lastBuildDate>/iu.exec(prefix.split("<item", 1)[0] ?? "")?.[1];
    const at = date ? Date.parse(date) : NaN;
    return at % MINUTE === 0 && at <= now && at > now - HOUR ? at : null;
  } catch {
    return null;
  }
}

export interface Status {
  /** When GDELT was last asked for new files. */
  updatedAt: number;
  /** Everything since this time is held. */
  coveredFrom: number;
  /** New articles were added. */
  added: boolean;
  latestFile?: number | null;
  metadataBatches?: number;
  gramVersion?: number;
}

/** Copies GDELT's article lists into a store. Unlike GDELT's search, these files are not rationed. */
export class Updater {
  private readonly store: Store;
  private readonly days: number;
  private readonly report: (status: Status) => void;
  private readonly getFile: GetFile;
  private readonly now: () => number;
  private readonly metadata: boolean;
  private readonly log: (message: string) => void;
  private outlets: Map<string, string> | null = null;
  private readonly announced = new Set<number>();
  private readonly metadataRetry = new Map<number, number>();

  constructor(
    store: Store,
    days: number,
    report: (status: Status) => void,
    getFile: GetFile = download,
    now = Date.now,
    log = (message: string) => console.error(message),
    metadata = process.env.GDELT_METADATA !== "0",
  ) {
    this.metadata = metadata;
    [this.store, this.days, this.report, this.getFile, this.now, this.log] = [store, days, report, getFile, now, log];
  }

  /** Fetch files not held yet, newest first, and drop those that are too old. */
  async update(latest: number | null = null): Promise<void> {
    await this.loadOutlets();
    const now = this.now();
    const oldest = now - this.days * DAY - QUARTER;
    this.store.dropBefore(oldest);

    const held = this.store.files();
    const misses = this.store.missingFiles();
    const due = this.rechecks(misses, now);
    const missesSet = new Set(misses);
    let changed = false;
    const repairs = misses.filter((at) => !due.has(at)).sort((a, b) =>
      Number(!missesSet.has(a + MINUTE) && !missesSet.has(a - MINUTE)) -
      Number(!missesSet.has(b + MINUTE) && !missesSet.has(b - MINUTE)) || b - a).slice(0, REPAIR_BATCH);
    if (latest && latest % MINUTE === 0 && latest <= now && latest > now - HOUR) this.announced.add(latest);
    for (const at of this.announced) if (held.has(at) || now - at > LATE_MS + POLL_MS) this.announced.delete(at);
    for (const [at, retry] of this.metadataRetry) if (retry <= now) this.metadataRetry.delete(at);
    const metadata = this.store.metadataFiles();
    const wanted = new Set(this.announced);
    // Retry the smaller, normalized GAL file throughout the edition,
    // even after a restart. Existing GEMG rows stay readable meanwhile.
    for (const at of metadata) if (now - at <= FIRST_MS) wanted.add(at);
    const ready = Math.max(now - GRACE, ...this.announced);
    for (let quarter = Math.floor(now / QUARTER) * QUARTER; quarter >= oldest; quarter -= QUARTER) {
      for (const minute of FILE_MINUTES) {
        const time = quarter + minute * MINUTE;
        if (time >= oldest && time <= ready && !held.has(time)) wanted.add(time);
      }
    }
    // Times still to come in, apart from the newest, which are often late.
    const times = [...wanted].sort((a, b) => b - a);
    const open = new Set(times.filter((time) => !metadata.has(time) && now - time > LATE_MS));
    let added = false;
    let reportedAt = -Infinity;
    const report = (): void => {
      let gap = -Infinity;
      for (const time of open) if (time > gap) gap = time;
      const metadataBatches = [...this.store.metadataFiles()].filter((at) => now - at <= FIRST_MS).length;
      this.report({ updatedAt: this.now(), latestFile: this.store.latestFile(), metadataBatches,
        coveredFrom: gap === -Infinity ? oldest : Math.floor(gap / QUARTER) * QUARTER + QUARTER, added });
      [added, reportedAt] = [false, performance.now()];
    };

    let failure: unknown = null;
    const fetchAll = async (times: number[]): Promise<void> => {
      const queue = times.values();
      await Promise.all(
        Array.from({ length: DOWNLOADS }, async () => {
          for (const time of queue) {
            try {
              if (await this.load(time, now, metadata.has(time))) added = true;
              else if (!metadata.has(time) && now - time > LATE_MS) {
                due.set(time, now + HOUR);
                changed = true;
              }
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
    // Repair previously missing batches after current news has been
    // served. Prioritize completely empty quarters, with two requests at
    // a time. The retry schedule survives restarts.
    if (repairs.length) {
      const queue = repairs.values();
      const recover = async () => {
        for (const at of queue) {
          try {
            if (await this.load(at, now, false, true)) added = true;
            else due.set(at, now + (now - at < DAY ? 12 * HOUR : this.days * DAY));
          } catch (error) {
            if (isDamaged(error)) throw error;
            due.set(at, now + HOUR);
            failure = error;
          }
        }
      };
      await Promise.all([recover(), recover()]);
      changed = true;
      if (added) report();
    }
    if (changed) this.store.setNote(REPAIR_LOG, Buffer.from(JSON.stringify([...due])));
    if (failure) this.log(`Article files could not all be read: ${failure instanceof Error ? failure.message : failure}`);
  }

  private rechecks(misses: number[], now: number): Map<number, number> {
    const kept = this.store.note(REPAIR_LOG);
    if (!kept) return new Map();
    try {
      const missing = new Set(misses);
      const saved = new Map<number, number>(JSON.parse(Buffer.from(kept).toString("utf8")));
      for (const [at, next] of saved) if (!missing.has(at) || !Number.isFinite(next) || next <= now) saved.delete(at);
      return saved;
    } catch { return new Map(); }
  }

  private async load(time: number, now: number, provisional: boolean, repair = false): Promise<boolean> {
    let unavailable: unknown;
    let primary: Entry[] | undefined;
    try {
      const file = await this.getFile(`${FILES}${stamp(time)}.gal.json.gz`);
      if (file) primary = this.read(file, time);
    } catch (error) {
      unavailable = error;
    }
    if (primary?.length) {
      this.store.add(time, primary);
      return true;
    }
    // Only use GEMG for recent announced batches, or the usual first
    // minute of a completed quarter if we missed the announcement.
    const age = now - time;
    const released = this.announced.has(time) || (time % QUARTER === MINUTE && age >= QUARTER);
    if (this.metadata && (repair || (released && age <= LATE_MS)) && !provisional && !this.metadataRetry.has(time)) {
      this.metadataRetry.set(time, now + 10 * MINUTE);
      const file = await this.getFile(`${METADATA}${stamp(time)}.gemg.json.gz`);
      if (file) {
        const entries = this.read(file, time, true);
        if (entries.length) {
          this.store.add(time, entries, "gemg");
          return true;
        }
      }
    }
    if (unavailable) throw unavailable;
    if (!provisional && age > LATE_MS) this.store.add(time, null);
    return false;
  }

  /** Which country each outlet publishes from, by its domain. The list does not change, so it is fetched once. */
  private async loadOutlets(): Promise<void> {
    if (this.outlets) return;
    try {
      const kept = this.store.note("outlets");
      const file = kept ? gunzipSync(kept) : await this.getFile(OUTLETS);
      if (!file) throw new Error("the list is gone");
      const outlets = outletMap(file);
      if (!kept) this.store.setNote("outlets", gzipSync(file));
      this.outlets = outlets;
    } catch (error) {
      this.log(`The list of outlets could not be read: ${error instanceof Error ? error.message : error}`);
    }
  }

  private read(file: Buffer, at: number, metadata = false): Entry[] {
    const entries: Entry[] = [];
    const seen = metadata ? new Set<string>() : null;
    const text = gunzipSync(file, { maxOutputLength: 112 * 1024 ** 2 }).toString("utf8");
    for (const line of text.split("\n")) {
      if (!line || line.length > 1024 ** 2) continue;
      let raw: Record<string, unknown>;
      try {
        raw = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (!raw || typeof raw !== "object") continue;
      if (metadata) raw = embeddedMetadata(raw);
      const url = httpUrl(raw.url);
      const full = tidyTitle(field(raw.title));
      if (!url || !full || full.length > 2048 || url.length > 8192) continue;
      if (seen?.has(url)) continue;
      seen?.add(url);
      const domain = field(raw.domain) || new URL(url).hostname;
      const title = withoutOutlet(full, domain);
      // GAL falls back to the file timestamp when it has no publication
      // date. Never give future or malformed dates a freshness boost.
      const date = field(raw.date);
      const publishedAt = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/u.test(date) ? Date.parse(date) : NaN;
      entries.push({
        ...(publishedAt > 0 && publishedAt < at && { publishedAt }),
        url,
        title,
        summary: tidySummary(field(raw.desc), full),
        image: httpUrl(raw.image),
        domain,
        language: metadata ? field(raw.lang) : languageName(field(raw.lang)),
        country: isPlaceless(url) ? "" : countryOf(domain, this.outlets ?? new Map()),
      });
    }
    return withoutRepeats(entries);
  }
}

export function outletMap(file: Buffer): Map<string, string> {
  const outlets = new Map<string, string>();
  for (const line of file.toString("utf8").split("\n")) {
    const [domain, , name] = line.split("\t");
    const country = findCountry(name);
    if (domain && country) outlets.set(domain, country.name);
  }
  return outlets;
}

const field = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

const languages = new Intl.DisplayNames("en", { type: "language" });

export function languageName(code: string): string {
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
