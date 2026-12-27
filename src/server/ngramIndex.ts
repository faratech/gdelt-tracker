import { DatabaseSync } from "node:sqlite";
import { gzipSync, gunzipSync } from "node:zlib";
import { isPlain, OPERATOR, plainWords } from "../shared/query.ts";
import { HOUR, MINUTE } from "../shared/time.ts";
import { matches, phraseKey, tokens, type GramBatch, type PhraseKey, type Signals } from "./ngramTerms.ts";
import { QUARTER, type Entry } from "./store.ts";

export const GRAM_WINDOW = 12 * HOUR;
export const GRAM_DELAY = 5 * MINUTE;
const MAX_BYTES = 3 * 1024 ** 3;
const CACHE_DOCUMENTS = 125_000;
const pathFor = (archive: string) => archive === ":memory:" ? archive : archive + ".webgrams";
const pack = (data: unknown) => gzipSync(JSON.stringify(data), { level: 1 });
const unpack = <T>(data: Uint8Array): T => JSON.parse(gunzipSync(data, { maxOutputLength: 32 * 1024 ** 2 }).toString("utf8")) as T;

interface Batch { at: number; documents: number; entries: number; bytes: number }
export interface GramNews {
  latest: number;
  oldest: number;
  batches: number;
  documents: number;
  entries: number;
  signals: Map<string, Signals>;
}

/** A plain search requires all significant words. Quoted phrases stay
 * together. Keep the existing search semantics for unsupported syntax. */
export function gramQuery(query: string): PhraseKey[] | null {
  if (/[()]/u.test(query) || /(^|\s)(?:-|OR\b)/u.test(query)) return null;
  const parts = isPlain(query) ? plainWords(query) : query.match(/"[^"]*"|[^\s"]+/gu) ?? [];
  const terms = new Set<string>();
  for (const item of parts) {
    if (item === "AND") continue;
    if (OPERATOR.test(item)) return null;
    const words = tokens(item.replace(/^"|"$/gu, ""));
    if (words.length > 4 || words.some((word) => !word || word.length > 128)) return null;
    terms.add(words.join(" "));
  }
  return terms.size && terms.size <= 8 ? [...terms].map(phraseKey) : null;
}

/** A separate, disposable SQLite index. Its writer runs outside both
 * the article loader and the read-only search worker. No article bodies. */
export class GramIndex {
  private readonly db: DatabaseSync;
  private readonly cache = new Map<number, Entry[]>();
  private cached = 0;
  constructor(archive: string, readOnly = false) {
    this.db = new DatabaseSync(pathFor(archive), { readOnly });
    this.db.exec("PRAGMA busy_timeout=1500; PRAGMA cache_size=-16000");
    if (readOnly) return;
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=NORMAL;
      PRAGMA journal_size_limit=33554432;
      CREATE TABLE IF NOT EXISTS batches(
        at INTEGER PRIMARY KEY, documents INTEGER, entries INTEGER, bytes INTEGER, urls BLOB, signals BLOB
      ) STRICT;
      CREATE TABLE IF NOT EXISTS buckets(at INTEGER, bucket INTEGER, data BLOB, PRIMARY KEY(at,bucket)) STRICT;
    `);
  }

  batches(): Batch[] {
    return this.db.prepare("SELECT at, documents, entries, bytes FROM batches ORDER BY at DESC").all() as unknown as Batch[];
  }

  /** Batches are immutable and committed as a unit. The byte budget
   * applies to indexed data. SQLite also uses pages and a journal. */
  save(batch: GramBatch, now: number): boolean {
    const { at, documents, entries } = batch;
    const before = this.batches();
    if (at < now - GRAM_WINDOW || at > now - GRAM_DELAY || before.some((b) => b.at === at)) return false;
    const urls = pack(batch.catalog), signals = pack(batch.signals);
    const bytes = urls.length + signals.length + entries * 8;
    if (before.reduce((n, b) => n + (b.at > at ? b.bytes : 0), bytes) > MAX_BYTES) return false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare("INSERT INTO batches VALUES (?, ?, ?, ?, ?, ?)");
      row.run(at, documents, entries, bytes, urls, signals);
      const add = this.db.prepare("INSERT INTO buckets VALUES (?, ?, ?)");
      for (const [bucket, hits] of batch.postings) add.run(at, bucket, hits);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.expire(now);
    return true;
  }

  expire(now: number): boolean {
    let total = 0, changed = false;
    for (const { at, bytes } of this.batches()) {
      total += bytes;
      if (at >= now - GRAM_WINDOW && total <= MAX_BYTES) continue;
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.prepare("DELETE FROM buckets WHERE at=?").run(at);
        this.db.prepare("DELETE FROM batches WHERE at=?").run(at);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
      changed = true;
    }
    return changed;
  }

  news(): GramNews {
    const rows = this.batches();
    const signals = new Map<string, Signals>();
    let documents = 0, entries = 0;
    const get = this.db.prepare("SELECT signals FROM batches WHERE at=?");
    for (const row of rows) {
      documents += row.documents;
      entries += row.entries;
      const packed = get.get(row.at)?.signals;
      if (packed instanceof Uint8Array) {
        for (const [key, value] of unpack<GramBatch["signals"]>(packed)) if (!signals.has(key)) signals.set(key, value);
      }
    }
    return { latest: rows[0]?.at ?? 0, oldest: rows.at(-1)?.at ?? 0, batches: rows.length, documents, entries, signals };
  }

  /** Return only matching table-of-contents entries. Query and removal
   * filters are still applied before readers can see an article. */
  *lookup(keys: PhraseKey[], since: number, until?: number): Generator<{ at: number; articles: Entry[] }> {
    if (!keys.length) return;
    const get = this.db.prepare("SELECT data FROM buckets WHERE at=? AND bucket=?");
    const table = this.db.prepare("SELECT urls FROM batches WHERE at=?");
    const start = Math.ceil(since / QUARTER) * QUARTER;
    for (const { at } of this.batches()) {
      if (at < start || (until !== undefined && at >= until)) continue;
      let selected: Set<number> | undefined;
      for (const key of keys) {
        const data = get.get(at, key.bucket)?.data;
        const hits = data instanceof Uint8Array ? matches(data, key) : new Set<number>();
        if (selected) {
          for (const id of selected) if (!hits.has(id)) selected.delete(id);
        } else selected = hits;
        if (!selected.size) break;
      }
      if (!selected?.size) continue;
      let local = this.cache.get(at);
      if (!local) {
        const data = table.get(at)?.urls;
        if (!(data instanceof Uint8Array)) continue;
        local = unpack<Entry[]>(data);
        while (this.cached + local.length > CACHE_DOCUMENTS && this.cache.size) {
          const key = this.cache.keys().next().value!;
          this.cached -= this.cache.get(key)!.length;
          this.cache.delete(key);
        }
        this.cache.set(at, local);
        this.cached += local.length;
      }
      const articles = [...selected].flatMap((slot) => local[slot] ?? []);
      if (articles.length) yield { at, articles };
    }
  }

  close(): void { this.db.close(); }
}
