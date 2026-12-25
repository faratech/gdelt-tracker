// Stories that made the home page or a section, kept so that a link to one goes
// on working after the news archive has let go of its reports.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";
import { idOf } from "../shared/links.ts";
import { DAY } from "../shared/time.ts";
import { toStory } from "../shared/stories.ts";
import type { Article } from "../shared/types.ts";
import { onePerOutlet } from "./top.ts";

/** A story as it is kept. */
export interface Page {
  id: string;
  /** The report whose headline is in the address, which should not change. */
  named: Pick<Article, "url" | "domain" | "title">;
  /** When it last gained reports. */
  changedAt: number;
  articles: Article[];
}

export type Listed = Omit<Page, "articles">;

/** Reports kept of one story. */
const MAX_REPORTS = 400;
const TABLES = `
  CREATE TABLE IF NOT EXISTS stories (
    id TEXT PRIMARY KEY, named TEXT NOT NULL, changed INTEGER NOT NULL, print TEXT NOT NULL, articles BLOB NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS by_change ON stories (changed);
  CREATE TABLE IF NOT EXISTS reports (name TEXT PRIMARY KEY, story TEXT NOT NULL) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS by_story ON reports (story);
`;

export class Pages {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    // Unlike the news archive, this cannot be fetched again, so a damaged file is left as it is and reported.
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
    this.db.exec(TABLES);
  }

  /**
   * Keep these stories, joining each to what is known of it already. Reports
   * from before `since` are out of sight of the grouping, so they stay. Newer
   * ones that are no longer in the story were grouped wrongly, so they go.
   */
  *save(stories: Article[][], since: number, now = Date.now()): Generator<void, void> {
    const taken = new Set<string>();
    for (const articles of stories) {
      yield;
      const names = articles.map((a) => idOf(a.url));
      const known = this.mostNamed(names, taken);
      const first = articles.at(-1);
      if (!first) continue;
      // The first report's name may lead to a story it has since left.
      const id = known ?? names.toReversed().find((name) => !taken.has(name) && !this.has(name));
      if (!id) continue;
      taken.add(id);
      const print = `${articles.length} ${names[0]} ${names.at(-1)} ${idOf(names.join())}`;
      if (known && this.sql("SELECT print FROM stories WHERE id = ?").get(id)?.print === print) continue;
      this.write(id, articles, names, print, since, now);
    }
  }

  /** The story that a report belongs to, by the report's name or the story's own. */
  find(name: string): Page | null {
    const id = this.has(name) ? name : this.sql("SELECT story FROM reports WHERE name = ?").get(name)?.story;
    const row = typeof id === "string" ? this.sql("SELECT * FROM stories WHERE id = ?").get(id) : undefined;
    if (!row) return null;
    return { ...listed(row), articles: JSON.parse(gunzipSync(row.articles as Uint8Array).toString()) as Article[] };
  }

  /** The stories that changed last, newest first. */
  latest(count: number): Listed[] {
    return this.sql("SELECT id, named, changed FROM stories ORDER BY changed DESC LIMIT ?").all(count).map(listed);
  }

  dropBefore(time: number): void {
    this.together(() => {
      this.sql("DELETE FROM reports WHERE story IN (SELECT id FROM stories WHERE changed < ?)").run(time);
      this.sql("DELETE FROM stories WHERE changed < ?").run(time);
    });
  }

  close(): void {
    this.db.close();
  }

  private has(id: string): boolean {
    return this.sql("SELECT 1 FROM stories WHERE id = ?").get(id) !== undefined;
  }

  /** The story most of these reports are in. One that another group has taken is not given twice. */
  private mostNamed(names: string[], taken: Set<string>): string | null {
    const counts = new Map<string, number>();
    for (const name of names) {
      const story = this.sql("SELECT story FROM reports WHERE name = ?").get(name)?.story;
      if (typeof story === "string" && !taken.has(story)) counts.set(story, (counts.get(story) ?? 0) + 1);
    }
    let best: string | null = null;
    for (const [story, count] of counts) if (best === null || count > (counts.get(best) ?? 0)) best = story;
    return best;
  }

  private write(id: string, articles: Article[], names: string[], print: string, since: number, now: number): void {
    const before = this.find(id);
    const urls = new Set(articles.map((a) => a.url));
    const past = before?.articles.filter((a) => (a.seenAt ?? 0) < since && !urls.has(a.url)) ?? [];
    const all = onePerOutlet([...articles, ...past].sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0)));
    // Keep the first report, which marks where the story began.
    const kept = all.length <= MAX_REPORTS ? all : [...all.slice(0, MAX_REPORTS - 1), ...all.slice(-1)];
    const had = new Set(before?.articles.map((a) => a.url));
    const gained = kept.some((a) => !had.has(a.url));
    const { lead } = toStory(articles);
    const named = before?.named ?? { url: lead.url, domain: lead.domain, title: lead.title };
    const packed = gzipSync(JSON.stringify(kept));
    this.together(() => {
      this.sql("INSERT OR REPLACE INTO stories VALUES (?, ?, ?, ?, ?)").run(id, JSON.stringify(named), gained ? now : (before?.changedAt ?? now), print, packed);
      const note = this.sql("INSERT OR REPLACE INTO reports VALUES (?, ?)");
      for (const name of names) note.run(name, id);
    });
  }

  private sql(text: string): StatementSync {
    let statement = this.statements.get(text);
    if (!statement) this.statements.set(text, (statement = this.db.prepare(text)));
    return statement;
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

const listed = (row: Record<string, unknown>): Listed => ({ id: String(row.id), named: JSON.parse(String(row.named)) as Listed["named"], changedAt: Number(row.changed) });

/** Keeps the file up to date, and drops what is older than so many days. Zero keeps everything. */
export class PageKeeper {
  readonly pages: Pages;
  private readonly days: number;
  private droppedAt = 0;

  constructor(pages: Pages, days: number) {
    [this.pages, this.days] = [pages, days];
  }

  *keep(stories: Article[][], since: number): Generator<void, void> {
    yield* this.pages.save(stories, since);
    if (this.days === 0 || Date.now() - this.droppedAt < DAY) return;
    this.droppedAt = Date.now();
    this.pages.dropBefore(Date.now() - this.days * DAY);
  }
}
