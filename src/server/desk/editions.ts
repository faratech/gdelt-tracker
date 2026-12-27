import { DatabaseSync } from "node:sqlite";
import type { NewsReport } from "../../shared/reports.ts";
import { DAY, HOUR, MINUTE } from "../../shared/time.ts";
import { Catalog, type CatalogFilter, type CatalogPage } from "./catalog.ts";
import { Cache } from "../cache.ts";

export type DelayReason = "sources" | "review" | "provider";

export interface Edition {
  report: NewsReport;
  /** Digest of the selected GDELT records, to detect a changed story. */
  key: string;
  /** Digest per article read, including articles already considered for an update. */
  fingerprints: Record<string, string>;
}

/** Only our own copy, links, source labels and digests survive a restart.
 * Replacing a story including its update history is one atomic transaction. */
export class Editions {
  private readonly db: DatabaseSync;
  private readonly catalog: Catalog;
  /** A list is read many times per edition. Cache misses as well as hits,
   * invalidate on writes and always check source removals in NewsDesk. */
  private readonly cache = new Cache<Edition | null>(256);
  private generation = 0;
  private revision = 0;
  private checkAfter = 0;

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
      CREATE TABLE IF NOT EXISTS retry (
        story TEXT PRIMARY KEY, failures INTEGER NOT NULL, reason TEXT NOT NULL, retry_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS free_calls (at INTEGER NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS by_call ON free_calls(at);
      CREATE TABLE IF NOT EXISTS cooldown (
        id INTEGER PRIMARY KEY CHECK(id=1), until INTEGER NOT NULL
      ) STRICT;
    `);
    this.catalog = new Catalog(this.db);
  }

  /** Detect operator corrections committed on another connection. The
   * connection's own writes invalidate their individual keys below. */
  private refresh(force = false): void {
    const now = performance.now();
    if (!force && now < this.checkAfter) return;
    this.checkAfter = now + 1000;
    const generation = Number(this.db.prepare("PRAGMA data_version").get()!.data_version);
    if (generation !== this.generation) {
      this.cache.clear();
      this.revision++;
    }
    this.generation = generation;
  }

  /** Includes operator corrections made through a second connection. */
  publishedRevision(): number {
    this.refresh();
    return this.revision;
  }

  get(id: string, force = false): Edition | null {
    this.refresh(force);
    const cached = this.cache.get(id, 60_000);
    if (cached !== undefined) return cached;
    const row = this.db.prepare("SELECT selection, fingerprints, report FROM editions WHERE id = ?").get(id);
    const value: Edition | null = row ? { key: String(row.selection), fingerprints: JSON.parse(String(row.fingerprints)), report: JSON.parse(String(row.report)) } : null;
    // When the operator corrects the headline itself, stop advertising
    // the original claim in new links. Existing links resolve by ID.
    if (value?.report.updates.some((u) => u.correction && /\bheadline\b/iu.test(u.text))) value.report.slug = "";
    this.cache.set(id, value);
    return value;
  }

  /** Small index for deciding what to refresh without reading entire stories. */
  recent(since: number): Map<string, { key: string; checked: number }> {
    const rows = this.db.prepare("SELECT id, selection, checked FROM editions WHERE updated > ?").all(since);
    return new Map(rows.map((r) => [String(r.id), { key: String(r.selection), checked: Number(r.checked) }]));
  }

  /** A correction can be committed by the operator while a draft is
   * being prepared. Never overwrite a different edition with stale work. */
  save({ report, key, fingerprints }: Edition, expectedUpdate?: number): boolean {
    if (!report.id) throw new Error("A private selection cannot be published.");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (expectedUpdate !== undefined) {
        const current = this.db.prepare("SELECT updated FROM editions WHERE id=?").get(report.id);
        if (Number(current?.updated ?? 0) !== expectedUpdate) {
          this.db.exec("ROLLBACK");
          return false;
        }
      }
      this.db.prepare(`INSERT INTO editions VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET updated=excluded.updated, checked=excluded.checked,
          selection=excluded.selection, fingerprints=excluded.fingerprints, report=excluded.report`).run(
        report.id, report.updatedAt, report.checkedAt, key, JSON.stringify(fingerprints), JSON.stringify(report),
      );
      this.catalog.index(report);
      this.db.exec("COMMIT");
      // Checking unchanged sources does not publish a new version.
      if (expectedUpdate !== report.updatedAt) this.revision++;
      return true;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.cache.delete(report.id);
    }
  }

  browse(filter: CatalogFilter, limit: number, visible: (id: string) => NewsReport | null): CatalogPage {
    this.refresh(true);
    return this.catalog.browse(filter, limit, visible);
  }

  latest(limit: number): NewsReport[] {
    this.refresh(true);
    const rows = this.db.prepare("SELECT id FROM editions ORDER BY updated DESC, id LIMIT ?").all(limit);
    return rows.flatMap((r) => this.get(String(r.id))?.report ?? []);
  }

  callsSince(since: number): number[] {
    return this.db.prepare("SELECT at FROM free_calls WHERE at >= ? ORDER BY at").all(since).map((r) => Number(r.at));
  }

  recordCall(at: number): void {
    this.db.prepare("DELETE FROM free_calls WHERE at < ?").run(at - DAY);
    this.db.prepare("INSERT INTO free_calls VALUES (?)").run(at);
  }

  pausedUntil(): number {
    return Number(this.db.prepare("SELECT until FROM cooldown WHERE id=1").get()?.until ?? 0);
  }

  pauseUntil(time: number): void {
    this.db.prepare("INSERT OR REPLACE INTO cooldown VALUES (1, ?)").run(time);
  }

  /** Last selection tried per story, even if the sources were unavailable.
   * Separate from the budget so a new selection still costs a check. */
  attempted(now: number) {
    const rows = this.db.prepare(`
      SELECT story, selection, started, failures, reason, retry_at
      FROM background_sources LEFT JOIN retry USING (story) WHERE started > ?
    `).all(now - HOUR);
    return new Map(rows.map((r) => [String(r.story), {
      at: Number(r.started), key: String(r.selection), failures: Number(r.failures),
      // A restart can interrupt a job between reserve and save/defer. The
      // completed edition has its own check time, so recover lost work soon.
      reason: r.reason as DelayReason | null, retryAt: Number(r.retry_at ?? (Number(r.started) + MINUTE)),
    }]));
  }

  defer(id: string, failures: number, reason: DelayReason, retryAt: number): void {
    this.db.prepare("INSERT OR REPLACE INTO retry VALUES (?, ?, ?, ?)").run(id, failures, reason, retryAt);
  }

  /** The rolling hourly cap is optional. Only real model calls count toward
   * the provider limits, including calls made by readers and reviewers. */
  reserve(now: number, limit: number | null, id: string, key: string): boolean {
    this.db.prepare("DELETE FROM background WHERE started <= ?").run(now - HOUR);
    if (limit !== null && Number(this.db.prepare("SELECT count(*) AS n FROM background").get()!.n) >= limit) return false;
    this.db.prepare("INSERT INTO background VALUES (?)").run(now);
    this.db.prepare("DELETE FROM background_sources WHERE started <= ?").run(now - HOUR);
    this.db.prepare("DELETE FROM retry WHERE story = ? OR retry_at < ?").run(id, now - HOUR);
    this.db.prepare("INSERT OR REPLACE INTO background_sources VALUES (?, ?, ?)").run(id, key, now);
    return true;
  }

  expire(before: number): void {
    if (!this.db.prepare("SELECT 1 FROM editions WHERE updated < ? LIMIT 1").get(before)) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.catalog.expire(before);
      this.db.prepare("DELETE FROM editions WHERE updated < ?").run(before);
      this.db.exec("COMMIT");
      this.cache.clear();
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}
