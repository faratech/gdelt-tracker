import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { findCountry } from "../shared/countries.ts";
import type { SearchFilters } from "../shared/search.ts";
import { MINUTE } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import { toIndexed } from "./match.ts";

/** Raise this when the tables change. An older file is then thrown away and loaded again. */
const VERSION = 2;
export const QUARTER = 15 * MINUTE;
/** Room for this many articles in each minute's file. */
const PER_MINUTE = 2 ** 20;

/** Articles are numbered by time, so the index can go through them newest first. */
const idFrom = (time: number): number => Math.floor(time / MINUTE) * PER_MINUTE;
/** GDELT's own search dates articles by the quarter of an hour. */
const seenAt = (id: number): number => Math.floor((Math.floor(id / PER_MINUTE) * MINUTE) / QUARTER) * QUARTER;

export type Entry = Pick<Article, "url" | "title" | "summary" | "image" | "domain" | "language" | "country" | "publishedAt">;
type Row = { id: number; url: string; title: string; summary: string; image: string | null; domain: string; language: string; country: string };

const TABLES = `
  CREATE TABLE files (time INTEGER PRIMARY KEY, found INTEGER NOT NULL) STRICT;
  CREATE TABLE notes (name TEXT PRIMARY KEY, value BLOB NOT NULL) STRICT;
  CREATE TABLE articles (
    id INTEGER PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL, image TEXT,
    domain TEXT NOT NULL, language TEXT NOT NULL, country TEXT NOT NULL
  ) STRICT;
  CREATE VIRTUAL TABLE words USING fts5(
    title, summary, place, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 2 categories 'L* M* N* Co'"
  );
  PRAGMA user_version = ${VERSION};
`;

/** News articles in a file on disk, with an index of the words in their headlines and summaries. */
export class Store {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  /** Existing installations can keep their archive. Until older files expire,
   * ranges containing them use the exact SQL predicates without index hints. */
  private readonly taggedAfter: number;
  private readonly hasDates: boolean;

  /** @param afresh Throw away what the file holds. */
  constructor(path: string, afresh = false, readOnly = false) {
    if (readOnly) {
      this.db = new DatabaseSync(path, { readOnly: true });
      this.db.exec("PRAGMA busy_timeout = 2000; PRAGMA cache_size = -32000");
      this.hasDates = !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name='publication'").get();
      this.taggedAfter = this.tagBoundary();
      return;
    }
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    let db: DatabaseSync | undefined;
    try {
      if (!afresh) db = open(path);
    } catch (error) {
      if (!isDamaged(error)) throw error;
    }
    if (!db) {
      // It only holds copies of public files, so starting again loses nothing.
      for (const ending of ["", "-wal", "-shm"]) rmSync(path + ending, { force: true });
      db = open(path);
    }
    if (!db) throw new Error("The news archive could not be opened.");
    this.db = db;
    this.hasDates = true;
    this.taggedAfter = this.tagBoundary();
  }

  private tagBoundary(): number {
    const value = this.note("tags-after");
    return value ? Number(Buffer.from(value).toString()) : Number.MAX_SAFE_INTEGER;
  }

  private sql(text: string): StatementSync {
    const known = this.statements.get(text);
    if (known) return known;
    const statement = this.db.prepare(text);
    this.statements.set(text, statement);
    return statement;
  }

  private write(text: string): StatementSync {
    const statement = this.sql(text);
    // run() reports the connection's last insert ID even for DELETE and
    // ignored inserts. FTS5 deletions can leave a 64-bit internal ID there.
    statement.setReadBigInts(true);
    return statement;
  }

  /** The times of the files that need not be asked for again. */
  files(): Set<number> {
    return new Set(this.sql("SELECT time FROM files").all().map((row) => Number(row.time)));
  }

  /** Some 404s outlast the first hour of retries. */
  missingFiles(): number[] {
    return this.sql("SELECT time FROM files WHERE found = 0 ORDER BY time DESC").all().map((row) => Number(row.time));
  }

  /** Only fetch phrase files for actual article batches, including
   * unusual minutes and those recovered from embedded metadata. */
  articleFiles(since: number): number[] {
    return this.sql("SELECT time FROM files WHERE found > 0 AND time >= ? ORDER BY time DESC").all(since).map((row) => Number(row.time));
  }

  /** GEMG can arrive before GAL, especially during cached 404s. Keep
   * its rows searchable but allow a later GAL file to supersede them. */
  metadataFiles(): Set<number> {
    return new Set(this.sql("SELECT time FROM files WHERE found = 2").all().map((row) => Number(row.time)));
  }

  /** A successful file download, as distinct from the last attempted poll. */
  latestFile(): number | null {
    const last = this.sql("SELECT time FROM files WHERE found > 0 ORDER BY time DESC LIMIT 1").get();
    return last ? Number(last.time) : null;
  }

  /** Add one file's articles, or note that there is none for this time. */
  add(time: number, entries: Entry[] | null, source: "gal" | "gemg" = "gal"): void {
    this.together(() => {
      // Another server may share this folder. Check provenance inside
      // the transaction and never replace a batch with an empty one.
      if (source === "gemg" && !entries?.length) return;
      if (entries?.length) {
        const previous = this.sql("SELECT found FROM files WHERE time = ?").get(time)?.found;
        if (previous === 0) this.write("DELETE FROM files WHERE time = ?").run(time);
        else if (previous === 2 && source === "gal") this.remove(time);
      }
      const found = source === "gemg" ? 2 : entries ? 1 : 0;
      const added = this.write("INSERT OR IGNORE INTO files VALUES (?, ?)").run(time, found);
      if (!added.changes || !entries) return;
      const article = this.write("INSERT INTO articles VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      const words = this.write("INSERT INTO words (rowid, title, summary, place) VALUES (?, ?, ?, ?)");
      const date = this.write("INSERT INTO publication VALUES (?, ?)");
      let id = idFrom(time);
      // Last first, so that the newest-first order keeps the order of the file.
      for (const { url, title, image, domain, language, country, summary, publishedAt } of entries.slice(0, PER_MINUTE).reverse()) {
        article.run(id, url, title, summary, image, domain, language, country);
        if (publishedAt && publishedAt < seenAt(id)) date.run(id, publishedAt);
        words.run(id, toIndexed(title), toIndexed(summary), `${placeWord(country)} ${domainWords(domain)} ${languageWord(language)}`);
        id++;
      }
    });
  }

  /** Forget everything from before a time. */
  dropBefore(time: number): void {
    const old = this.sql("SELECT time FROM files WHERE time < ? ORDER BY time").all(time);
    // One file at a time, so that nothing else has to wait long.
    for (const row of old) {
      const from = Number(row.time);
      this.together(() => this.remove(from));
    }
  }

  private remove(time: number): void {
    const range = [idFrom(time), idFrom(time) + PER_MINUTE] as const;
    this.write("DELETE FROM words WHERE rowid IN (SELECT id FROM articles WHERE id >= ? AND id < ?)").run(...range);
    this.write("DELETE FROM publication WHERE id >= ? AND id < ?").run(...range);
    this.write("DELETE FROM articles WHERE id >= ? AND id < ?").run(...range);
    this.write("DELETE FROM files WHERE time = ?").run(time);
  }

  note(name: string): Uint8Array | null {
    return (this.sql("SELECT value FROM notes WHERE name = ?").get(name)?.value as Uint8Array | undefined) ?? null;
  }

  setNote(name: string, value: Uint8Array): void {
    this.write("INSERT OR REPLACE INTO notes VALUES (?, ?)").run(name, value);
  }

  /** Matches in the index's own syntax (see toMatch), newest first. */
  *search(match: string, since: number, country: string | null, until?: number, filters: SearchFilters = {}): Generator<Omit<Article, "relevance">> {
    const start = idFrom(Math.ceil(since / QUARTER) * QUARTER);
    let place = country === null ? "" : ` AND place : "${placeWord(country)}"`;
    if (start > this.taggedAfter) {
      if (filters.domain) place += ` AND place : "${domainWords(filters.domain)}"`;
      if (filters.language) place += ` AND place : "${languageWord(filters.language)}"`;
    }
    const where = ["words MATCH ?", "words.rowid >= ?"];
    const args: (string | number)[] = [`{title summary} : (${match})${place}`, start];
    if (until !== undefined) {
      where.push("words.rowid < ?");
      args.push(idFrom(until));
    }
    if (filters.domain) {
      where.push("(a.domain = ? COLLATE NOCASE OR a.domain LIKE ?)");
      args.push(filters.domain, `%.${filters.domain}`);
    }
    if (filters.language) {
      where.push("a.language = ? COLLATE NOCASE");
      args.push(filters.language);
    }
    // Filter before the result cap, including narrow searches in older files.
    const rows = this
      .sql(`SELECT a.* FROM words JOIN articles a ON a.id = words.rowid WHERE ${where.join(" AND ")} ORDER BY words.rowid DESC`)
      .iterate(...args);
    for (const row of rows) yield toArticle(row as Row);
  }

  /** Resolve TOC URLs only against the matching minute. Rechecking the
   * URL avoids stale row numbers when GAL replaces a provisional batch. */
  *byUrl(at: number, urls: string[]): Generator<Omit<Article, "relevance">> {
    const get = this.sql(`SELECT * FROM articles WHERE id >= ? AND id < ?
      AND url IN (SELECT value FROM json_each(?)) ORDER BY id DESC`);
    const rows = get.iterate(idFrom(at), idFrom(at) + PER_MINUTE, JSON.stringify(urls));
    for (const row of rows) yield toArticle(row as Row);
  }

  /** Every article in one language, newest first. */
  *recent(since: number, language: string): Generator<Omit<Article, "relevance">> {
    // Read a part at a time: a list held open for long would keep the file from being tidied.
    // Filter the language in SQLite to avoid materializing every other
    // language in the server while preparing an edition.
    const fields = this.hasDates ? "a.*, p.publishedAt" : "a.*";
    const join = this.hasDates ? "LEFT JOIN publication p ON p.id = a.id" : "";
    const part = this.sql(`SELECT ${fields} FROM articles a ${join} WHERE a.id >= ? AND a.id < ? AND a.language = ? ORDER BY a.id DESC LIMIT 1000`);
    const from = idFrom(Math.ceil(since / QUARTER) * QUARTER);
    for (let before = Number.MAX_SAFE_INTEGER; ; ) {
      const rows = part.all(from, before, language) as (Row & { publishedAt?: number | null })[];
      for (const { publishedAt, ...row } of rows) {
        const article = toArticle(row);
        if (publishedAt) article.publishedAt = publishedAt;
        yield article;
      }
      const last = rows.at(-1);
      if (!last) return;
      before = last.id;
    }
  }

  close(): void {
    this.db.close();
  }

  private together(work: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

/** A country as a word of its own in the index, which finds one country's articles at once. */
const placeWord = (country: string): string => findCountry(country)?.code.toLowerCase() ?? "";

// Search the existing metadata column, outside the title/summary vocabulary.
// Give each domain label its own token to match subdomains too. SQL checks
// the exact suffix and language on the much smaller set of candidates.
const domainWords = (domain: string): string => "site" + domain.toLowerCase().replace(/[^a-z0-9.]/g, "").replaceAll(".", " site");
const languageWord = (language: string): string => "lang" + language.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

const toArticle = ({ id, ...row }: Row): Omit<Article, "relevance"> => ({ ...row, seenAt: seenAt(id) });

/** Open the file, or return nothing if it is from another version. */
function open(path: string): DatabaseSync | undefined {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -32000; PRAGMA journal_size_limit = 67108864");
    db.exec("BEGIN IMMEDIATE");
    const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
    if (version === 0) db.exec(TABLES);
    if (version === 0 || version === VERSION) {
      // Sparse date metadata is additive. Preserve existing archives and
      // use the observation time for older batches that have no metadata.
      db.exec("CREATE TABLE IF NOT EXISTS publication(id INTEGER PRIMARY KEY, publishedAt INTEGER NOT NULL) STRICT");
      db.exec("INSERT OR IGNORE INTO notes(name, value) VALUES ('tags-after', CAST((SELECT COALESCE(MAX(id), -1) FROM articles) AS BLOB))");
    }
    db.exec("COMMIT");
    if (version === 0 || version === VERSION) return db;
  } catch (error) {
    db.close();
    throw error;
  }
  db.close();
  return undefined;
}

/** SQLite's codes for a file that is damaged, or is something else. */
export const isDamaged = (error: unknown): boolean => [11, 26].includes(Number((error as { errcode?: number }).errcode) & 0xff);
