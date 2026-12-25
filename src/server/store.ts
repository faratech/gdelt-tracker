import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { findCountry } from "../shared/countries.ts";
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

export type Entry = Pick<Article, "url" | "title" | "summary" | "image" | "domain" | "language" | "country">;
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

  /** @param afresh Throw away what the file holds. */
  constructor(path: string, afresh = false) {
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
  }

  private sql(text: string): StatementSync {
    const known = this.statements.get(text);
    if (known) return known;
    const statement = this.db.prepare(text);
    this.statements.set(text, statement);
    return statement;
  }

  /** The times of the files that need not be asked for again. */
  files(): Set<number> {
    return new Set(this.sql("SELECT time FROM files").all().map((row) => Number(row.time)));
  }

  /** Add one file's articles, or note that there is none for this time. */
  add(time: number, entries: Entry[] | null): void {
    this.together(() => {
      // Another server may share this folder.
      const added = this.sql("INSERT OR IGNORE INTO files VALUES (?, ?)").run(time, entries ? 1 : 0);
      if (added.changes === 0 || !entries) return;
      const article = this.sql("INSERT INTO articles VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
      const words = this.sql("INSERT INTO words (rowid, title, summary, place) VALUES (?, ?, ?, ?)");
      let id = idFrom(time);
      // Last first, so that the newest-first order keeps the order of the file.
      for (const { url, title, image, domain, language, country, summary } of entries.slice(0, PER_MINUTE).reverse()) {
        article.run(id, url, title, summary, image, domain, language, country);
        words.run(id, toIndexed(title), toIndexed(summary), placeWord(country));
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
      this.together(() => {
        const range = [idFrom(from), idFrom(from) + PER_MINUTE] as const;
        this.sql("DELETE FROM words WHERE rowid IN (SELECT id FROM articles WHERE id >= ? AND id < ?)").run(...range);
        this.sql("DELETE FROM articles WHERE id >= ? AND id < ?").run(...range);
        this.sql("DELETE FROM files WHERE time = ?").run(from);
      });
    }
  }

  note(name: string): Uint8Array | null {
    return (this.sql("SELECT value FROM notes WHERE name = ?").get(name)?.value as Uint8Array | undefined) ?? null;
  }

  setNote(name: string, value: Uint8Array): void {
    this.sql("INSERT OR REPLACE INTO notes VALUES (?, ?)").run(name, value);
  }

  /** Matches in the index's own syntax (see toMatch), newest first. */
  *search(match: string, since: number, country: string | null): Generator<Omit<Article, "relevance">> {
    const place = country === null ? "" : ` AND place : "${placeWord(country)}"`;
    // Prepared anew, as another search may start before this one has been read to its end.
    const rows = this.db
      .prepare("SELECT a.* FROM words JOIN articles a ON a.id = words.rowid WHERE words MATCH ? AND words.rowid >= ? ORDER BY words.rowid DESC")
      .iterate(`{title summary} : (${match})${place}`, idFrom(Math.ceil(since / QUARTER) * QUARTER));
    for (const row of rows) yield toArticle(row as Row);
  }

  /** Every article in one language, newest first. */
  *recent(since: number, language: string): Generator<Omit<Article, "relevance">> {
    // Read a part at a time: a list held open for long would keep the file from being tidied.
    const part = this.sql("SELECT * FROM articles WHERE id >= ? AND id < ? ORDER BY id DESC LIMIT 1000");
    const from = idFrom(Math.ceil(since / QUARTER) * QUARTER);
    for (let before = Number.MAX_SAFE_INTEGER; ; ) {
      const rows = part.all(from, before) as Row[];
      for (const row of rows) if (row.language === language) yield toArticle(row);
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

const toArticle = ({ id, ...row }: Row): Omit<Article, "relevance"> => ({ ...row, seenAt: seenAt(id) });

/** Open the file, or return nothing if it is from another version. */
function open(path: string): DatabaseSync | undefined {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -32000; PRAGMA journal_size_limit = 67108864");
    db.exec("BEGIN IMMEDIATE");
    const version = Number(db.prepare("PRAGMA user_version").get()?.user_version);
    if (version === 0) db.exec(TABLES);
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
