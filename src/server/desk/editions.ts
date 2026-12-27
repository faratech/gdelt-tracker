import { DatabaseSync } from "node:sqlite";
import type { NewsReport } from "../../shared/reports.ts";
import { HOUR } from "../../shared/time.ts";
import { Cache } from "../cache.ts";

export interface Edition {
  report: NewsReport;
  /** Digest of the selected GDELT records, to detect a changed story. */
  key: string;
  /** Digest per article read, including articles already considered for an update. */
  fingerprints: Record<string, string>;
}

/** Only our own copy, links, source labels and digests survive a restart.
 * Replacing a story including its update history is one atomic statement. */
export class Editions {
  private readonly db: DatabaseSync;
  /** A list is read many times per edition. Cache misses as well as hits,
   * invalidate on writes and always check source removals in NewsDesk. */
  private readonly cache = new Cache<Edition | null>(256);

  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS editions (
        id TEXT PRIMARY KEY, updated INTEGER NOT NULL, checked INTEGER NOT NULL,
        selection TEXT NOT NULL, fingerprints TEXT NOT NULL, report TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS by_update ON editions(updated DESC);
      CREATE TABLE IF NOT EXISTS background (started INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS background_sources (
        story TEXT PRIMARY KEY, selection TEXT NOT NULL, started INTEGER NOT NULL
      ) STRICT;
    `);
  }

  get(id: string): Edition | null {
    const cached = this.cache.get(id, 60_000);
    if (cached !== undefined) return cached;
    const row = this.db.prepare("SELECT selection, fingerprints, report FROM editions WHERE id = ?").get(id);
    const value = row ? { key: String(row.selection), fingerprints: JSON.parse(String(row.fingerprints)), report: JSON.parse(String(row.report)) } : null;
    this.cache.set(id, value);
    return value;
  }

  /** Small index for deciding what to refresh without reading entire stories. */
  recent(since: number): Map<string, { key: string; checked: number }> {
    const rows = this.db.prepare("SELECT id, selection, checked FROM editions WHERE updated > ?").all(since);
    return new Map(rows.map((r) => [String(r.id), { key: String(r.selection), checked: Number(r.checked) }]));
  }

  save({ report, key, fingerprints }: Edition): void {
    if (!report.id) throw new Error("A private selection cannot be published.");
    this.db.prepare("INSERT OR REPLACE INTO editions VALUES (?, ?, ?, ?, ?, ?)").run(
      report.id, report.updatedAt, report.checkedAt, key, JSON.stringify(fingerprints), JSON.stringify(report),
    );
    this.cache.delete(report.id);
  }

  latest(limit: number): NewsReport[] {
    const rows = this.db.prepare("SELECT report FROM editions ORDER BY updated DESC, id LIMIT ?").all(limit);
    return rows.map((r) => JSON.parse(String(r.report)) as NewsReport);
  }

  /** Last selection tried per story, even if the sources were unavailable.
   * Separate from the budget so a new selection still costs a check. */
  attempted(now: number): Map<string, { at: number; key: string }> {
    const rows = this.db.prepare("SELECT story, selection, started FROM background_sources WHERE started > ?").all(now - HOUR);
    return new Map(rows.map((r) => [String(r.story), { at: Number(r.started), key: String(r.selection) }]));
  }

  /** Bound automatic work across restarts. Interactive requests have a separate allowance. */
  reserve(now: number, limit: number, id: string, key: string): boolean {
    this.db.prepare("DELETE FROM background WHERE started <= ?").run(now - HOUR);
    if (!this.db.prepare("INSERT INTO background SELECT ? WHERE (SELECT count(*) FROM background) < ?").run(now, limit).changes) return false;
    this.db.prepare("DELETE FROM background_sources WHERE started <= ?").run(now - HOUR);
    this.db.prepare("INSERT OR REPLACE INTO background_sources VALUES (?, ?, ?)").run(id, key, now);
    return true;
  }

  expire(before: number): void {
    if (this.db.prepare("DELETE FROM editions WHERE updated < ?").run(before).changes) this.cache.clear();
  }

  close(): void {
    this.db.close();
  }
}
