import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { findCountry } from "../shared/countries.ts";
import type { SearchQuery } from "../shared/query.ts";
import { DAY, HOUR, MINUTE, TIMESPANS } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import { httpUrl, isPlaceless, tidyTitle } from "./gdelt.ts";
import { relevance } from "./relevance.ts";

const FILES = "https://data.gdeltproject.org/gdeltv3/gal/";
const OUTLETS =
  "https://data.gdeltproject.org/blog/2018-news-outlets-by-country-may2018-update/MASTER-GDELTDOMAINSBYCOUNTRY-MAY2018.TXT";

const QUARTER = 15 * MINUTE;
/** GDELT writes its files one and two minutes into each quarter of an hour. */
const FILE_MINUTES = [1, 2];
/** Files appear some minutes late. After this, a missing one is not coming. */
const LATE_MS = HOUR;
const POLL_MS = 2 * MINUTE;
const DOWNLOADS = 8;
const MAX_FOUND = 2000;
const SUMMARY_LENGTH = 300;

/** Fetch a file, or null if it does not exist. */
export type GetFile = (url: string) => Promise<Buffer | null>;

/** The articles of one file, kept as bytes because they take far less memory than objects. */
interface Slice {
  seenAt: number;
  /** One article per line: its headline and summary in lower case. */
  text: Buffer;
  textStarts: Uint32Array;
  /** One article per line: url, title, image, domain and language. */
  records: Buffer;
  recordStarts: Uint32Array;
}

/**
 * The last day of GDELT's article lists, held in memory. Unlike GDELT's search,
 * these files are not rationed, so searching them takes milliseconds. They have
 * headlines and summaries only, where GDELT searches the full text of articles
 * in every language, so this finds fewer.
 */
export class Archive {
  private readonly slices = new Map<number, Slice>();
  private readonly missing = new Set<number>();
  private outlets = new Map<string, string>();
  private readonly getFile: GetFile;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private updatedAt: number | null = null;
  /** Called after new articles are loaded. */
  onArticles: () => void = () => undefined;

  constructor(getFile: GetFile = download, now = Date.now, log = (message: string) => console.error(message)) {
    this.getFile = getFile;
    this.now = now;
    this.log = log;
  }

  /** Load the last day, then keep up. Resolves once the first load is over. */
  async start(): Promise<void> {
    await Promise.all([this.update(), this.loadOutlets()]);
    const poll = async (): Promise<void> => {
      await this.update();
      if (this.outlets.size === 0) await this.loadOutlets();
      setTimeout(() => void poll(), POLL_MS).unref();
    };
    setTimeout(() => void poll(), POLL_MS).unref();
  }

  /** Fetch files not held yet, newest first, and drop those over a day old. */
  async update(): Promise<void> {
    const now = this.now();
    const oldest = now - DAY;
    for (const time of this.slices.keys()) if (time < oldest) this.slices.delete(time);
    for (const time of this.missing) if (time < oldest) this.missing.delete(time);

    const wanted: number[] = [];
    for (let quarter = Math.floor(now / QUARTER) * QUARTER; quarter >= oldest; quarter -= QUARTER) {
      for (const minute of FILE_MINUTES) {
        const time = quarter + minute * MINUTE;
        if (time <= now && !this.slices.has(time) && !this.missing.has(time)) wanted.push(time);
      }
    }
    let failure: unknown = null;
    let added = false;
    const queue = wanted.values();
    await Promise.all(
      Array.from({ length: DOWNLOADS }, async () => {
        for (const time of queue) {
          try {
            const file = await this.getFile(`${FILES}${stamp(time)}.gal.json.gz`);
            if (file) {
              this.slices.set(time, await toSlice(time, file));
              added = true;
            } else if (now - time > LATE_MS) this.missing.add(time);
          } catch (error) {
            // It is asked for again at the next update.
            failure = error;
          }
        }
      }),
    );
    if (failure) this.log(`Article files could not all be read: ${failure instanceof Error ? failure.message : failure}`);
    else this.updatedAt = now;
    if (added) this.onArticles();
  }

  /** Which country each outlet publishes from, by its domain. */
  private async loadOutlets(): Promise<void> {
    try {
      const file = await this.getFile(OUTLETS);
      if (!file) throw new Error("the list is gone");
      const outlets = new Map<string, string>();
      for (const line of file.toString("utf8").split("\n")) {
        const [domain, , name] = line.split("\t");
        const country = findCountry(name);
        if (domain && country) outlets.set(domain, country.name);
      }
      this.outlets = outlets;
    } catch (error) {
      this.log(`The list of outlets could not be read: ${error instanceof Error ? error.message : error}`);
    }
  }

  /** Every recent article in one language, newest first. */
  *recent(ms: number, language: string): Generator<Article> {
    const ending = Buffer.from(`\t${language}`);
    const since = this.now() - ms;
    for (const [, slice] of [...this.slices].sort(([a], [b]) => b - a)) {
      if (slice.seenAt < since) continue;
      for (let line = 0; line < slice.recordStarts.length; line++) {
        const end = (slice.recordStarts[line + 1] ?? slice.records.length + 1) - 1;
        if (slice.records.compare(ending, 0, ending.length, end - ending.length, end) === 0) {
          yield this.article(slice, line, "");
        }
      }
    }
  }

  /** Newest matches first, or null if this cannot answer the search. */
  search(query: SearchQuery): { articles: Article[]; capped: boolean; updatedAt: number } | null {
    // Brackets and quotes are for GDELT's own search to interpret.
    if (this.updatedAt === null || /["()]/.test(query.q)) return null;
    const phrase = query.q.trim().replace(/\s+/g, " ");
    const needle = Buffer.from(phrase.toLowerCase());
    const since = this.now() - TIMESPANS[query.timespan].ms;
    const urls = new Set<string>();
    const titles = new Set<string>();
    const articles: Article[] = [];

    for (const time of [...this.slices.keys()].sort((a, b) => b - a)) {
      const slice = this.slices.get(time);
      if (!slice || slice.seenAt < since) continue;
      for (const line of matchingLines(slice, needle)) {
        const article = this.article(slice, line, phrase);
        const key = article.title.toLowerCase();
        if (urls.has(article.url) || titles.has(key)) continue;
        if (query.country && article.country !== query.country.name) continue;
        if (articles.length === MAX_FOUND) return { articles, capped: true, updatedAt: this.updatedAt };
        urls.add(article.url);
        titles.add(key);
        articles.push(article);
      }
    }
    return { articles, capped: false, updatedAt: this.updatedAt };
  }

  private article(slice: Slice, line: number, phrase: string): Article {
    const start = slice.recordStarts[line];
    const end = slice.recordStarts[line + 1] ?? slice.records.length + 1;
    const [url = "", title = "", image = "", domain = "", language = ""] = slice.records
      .toString("utf8", start, end - 1)
      .split("\t");
    return {
      url,
      title,
      seenAt: slice.seenAt,
      image: image || null,
      domain,
      language: languageName(language),
      country: isPlaceless(url) ? "" : countryOf(domain, this.outlets),
      relevance: relevance(title, phrase),
    };
  }
}

/** Find lines holding the phrase as whole words. */
function* matchingLines({ text, textStarts }: Slice, needle: Buffer): Generator<number> {
  const first = isWord(needle[0]);
  const last = isWord(needle.at(-1));
  let line = 0;
  for (let at = text.indexOf(needle); at >= 0; ) {
    let after = at + needle.length;
    // "election" also finds "elections".
    if (last && text[after] === 115) after++;
    const whole = !(first && isLetter(characterBefore(text, at))) && !(last && isLetter(text[after]));
    if (!whole) {
      at = text.indexOf(needle, at + 1);
      continue;
    }
    while ((textStarts[line + 1] ?? Infinity) <= at) line++;
    yield line;
    const next = textStarts[line + 1];
    if (next === undefined) return;
    at = text.indexOf(needle, next);
  }
}

/** An ASCII letter or digit. Scripts such as Chinese do not put spaces around words. */
const isWord = (byte: number | undefined): boolean =>
  byte !== undefined && ((byte >= 48 && byte <= 57) || (byte >= 97 && byte <= 122));
/** Anything a word could continue with, including accented letters. */
const isLetter = (byte: number | undefined): boolean => isWord(byte) || (byte !== undefined && byte >= 0xc3 && byte <= 0xdf);

/** The first byte of the UTF-8 character that ends just before this place. */
function characterBefore(text: Buffer, at: number): number | undefined {
  let i = at - 1;
  while (((text[i] ?? 0) & 0xc0) === 0x80) i--;
  return text[i];
}

const unzip = promisify(gunzip);

async function toSlice(time: number, file: Buffer): Promise<Slice> {
  const texts: string[] = [];
  const records: string[] = [];
  for (const line of (await unzip(file)).toString("utf8").split("\n")) {
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const url = httpUrl(raw.url);
    const title = tidyTitle(field(raw.title));
    if (!url || !title) continue;
    texts.push(`${title}\t${field(raw.desc).slice(0, SUMMARY_LENGTH)}`.toLowerCase());
    records.push(
      [url, title, httpUrl(raw.image) ?? "", field(raw.domain) || new URL(url).hostname, field(raw.lang)].join("\t"),
    );
  }
  const [text, textStarts] = toLines(texts);
  const [record, recordStarts] = toLines(records);
  // GDELT's own search dates articles by the quarter of an hour.
  return { seenAt: Math.floor(time / QUARTER) * QUARTER, text, textStarts, records: record, recordStarts };
}

const field = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

function toLines(lines: string[]): [Buffer, Uint32Array] {
  const starts = new Uint32Array(lines.length);
  let at = 0;
  lines.forEach((line, i) => {
    starts[i] = at;
    at += Buffer.byteLength(line) + 1;
  });
  return [Buffer.from(lines.join("\n")), starts];
}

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
