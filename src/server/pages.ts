// Stories that made the home page or a section, kept so that a link to one goes
// on working after the news archive has let go of its reports.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";
import { idOf } from "../shared/links.ts";
import { DAY } from "../shared/time.ts";
import { reach, toStory } from "../shared/stories.ts";
import type { Article } from "../shared/types.ts";
import { dayOf, endOf } from "./days.ts";
import { onePerOutlet, type Bar } from "./top.ts";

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

/** Reports kept of one story, at most one from each outlet a day. */
const MAX_REPORTS = 600;
/** What makes a story big enough for the feed. */
const BIG: Bar = { outlets: 20, countries: 3 };
const TABLES = `
  CREATE TABLE IF NOT EXISTS stories (
    id TEXT PRIMARY KEY, named TEXT NOT NULL, changed INTEGER NOT NULL, print TEXT NOT NULL, articles BLOB NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS by_change ON stories (changed);
  CREATE TABLE IF NOT EXISTS reports (name TEXT PRIMARY KEY, story TEXT NOT NULL) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS by_story ON reports (story);
  CREATE TABLE IF NOT EXISTS days (day TEXT NOT NULL, story TEXT NOT NULL, reach REAL NOT NULL, PRIMARY KEY (day, story)) STRICT, WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS by_story_day ON days (story);
  CREATE TABLE IF NOT EXISTS noted (story TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT, WITHOUT ROWID;
`;

export class Pages {
  /** When comparable groups recombine, preserve a published article link. */
  published?: (id: string) => boolean;
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();

  private readonly big: Bar;

  constructor(path: string, big = BIG) {
    this.big = big;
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
    // Measure all overlaps before changing any name assignments. Otherwise
    // a small, high-ranking offshoot can take the address from the larger
    // continuing story simply because it arrived first in the lineup.
    const groups = [];
    const links: { group: number; id: string; count: number; original: boolean }[] = [];
    for (const articles of stories) {
      yield;
      if (!articles.length) continue;
      const names = articles.map((a) => idOf(a.url));
      const counts = new Map<string, number>();
      for (const name of names) {
        const id = this.currentId(name);
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const group = groups.push({ articles, names }) - 1;
      for (const [id, count] of counts) links.push({ group, id, count, original: names.includes(id) });
    }
    // First let each previous story follow its strongest continuation.
    // If several stories recombine, prefer an existing published article
    // with substantial overlap. A single related report is insufficient
    // to displace a much stronger match.
    const owners = new Map<string, typeof links[number]>();
    for (const link of links) {
      const old = owners.get(link.id);
      if (!old || link.count > old.count || (link.count === old.count && link.original && !old.original)) owners.set(link.id, link);
    }
    const matches = Map.groupBy(owners.values(), (link) => link.group);
    const taken = new Set<string>();
    const hasArticle = this.published;
    for (const [group, { articles, names }] of groups.entries()) {
      yield;
      const options = (matches.get(group) ?? []).sort((a, b) => b.count - a.count || Number(b.original) - Number(a.original));
      const best = options[0];
      const published = best && options.length > 1 && hasArticle
        ? options.find((link) => link.count >= Math.max(2, best.count / 2) && hasArticle(link.id)) : undefined;
      const known = published ?? best;
      const id = known?.id ?? names.toReversed().find((name) => !taken.has(name) && !this.has(name));
      if (!id) continue;
      taken.add(id);
      const print = `${articles.length} ${names[0]} ${names.at(-1)} ${idOf(names.join())}`;
      if (known?.count === names.length && this.sql("SELECT print FROM stories WHERE id = ?").get(id)?.print === print) continue;
      this.write(id, articles, names, print, since, now);
    }
  }

  /** A URL can be the permanent address of an older article and also
   * belong to a new grouping. Only the live lineup uses this association. */
  currentId(name: string): string | null {
    const id = this.sql("SELECT story FROM reports WHERE name = ?").get(name)?.story;
    return typeof id === "string" ? id : null;
  }

  /** The story that a report belongs to, by the report's name or the story's own. */
  idFor(name: string): string | null {
    return this.has(name) ? name : this.currentId(name);
  }

  find(name: string): Page | null {
    const id = this.idFor(name);
    const page = id ? this.read(id) : null;
    return page && { ...page, articles: onePerOutlet(page.articles) };
  }

  /** The stories with the widest coverage on a day, widest first, with only its reports. */
  day(day: string, count: number): Page[] {
    return this.sql("SELECT story FROM days WHERE day = ? ORDER BY reach DESC, story LIMIT ?").all(day, count).flatMap(({ story }) => {
      const page = this.read(String(story));
      const articles = page?.articles.filter((a) => a.seenAt !== null && dayOf(a.seenAt) === day) ?? [];
      return page && articles.length > 0 ? [{ ...page, articles }] : [];
    });
  }

  /** The days that have stories, oldest first. */
  days(): string[] {
    return this.sql("SELECT DISTINCT day FROM days ORDER BY day").all().map(({ day }) => String(day));
  }

  /** The stories that became big last, newest first, and when they did. */
  noted(count: number): (Page & { notedAt: number })[] {
    return this.sql("SELECT story, at FROM noted ORDER BY at DESC, story LIMIT ?").all(count).flatMap(({ story, at }) => {
      const page = this.find(String(story));
      return page ? [{ ...page, notedAt: Number(at) }] : [];
    });
  }

  /** The stories that changed last, newest first. */
  latest(count: number): Listed[] {
    return this.sql("SELECT id, named, changed FROM stories ORDER BY changed DESC LIMIT ?").all(count).map(listed);
  }

  dropBefore(time: number): void {
    this.together(() => {
      for (const table of ["days", "noted"]) this.sql(`DELETE FROM ${table} WHERE story IN (SELECT id FROM stories WHERE changed < ?)`).run(time);
      this.sql("DELETE FROM reports WHERE story IN (SELECT id FROM stories WHERE changed < ?)").run(time);
      this.sql("DELETE FROM stories WHERE changed < ?").run(time);
    });
  }

  close(): void {
    this.db.close();
  }

  /** A story with all that is kept of it, which can be several reports from one outlet. */
  private read(id: string): Page | null {
    const row = this.sql("SELECT * FROM stories WHERE id = ?").get(id);
    return row ? { ...listed(row), articles: JSON.parse(gunzipSync(row.articles as Uint8Array).toString()) as Article[] } : null;
  }

  private has(id: string): boolean {
    return this.sql("SELECT 1 FROM stories WHERE id = ?").get(id) !== undefined;
  }

  private write(id: string, articles: Article[], names: string[], print: string, since: number, now: number): void {
    const before = this.read(id);
    const urls = new Set(articles.map((a) => a.url));
    const past = before?.articles.filter((a) => (a.seenAt ?? 0) < since && !urls.has(a.url)) ?? [];
    const all = onePerOutletADay([...articles, ...past].sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0)));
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
      this.count(id, kept, since);
      const at = bigSince(kept, this.big);
      if (at !== null) this.sql("INSERT OR IGNORE INTO noted VALUES (?, ?)").run(id, Math.min(at, now));
    });
  }

  /** Note how widely a story was reported on each day. Days that were over before `since` stay as they are. */
  private count(id: string, articles: Article[], since: number): void {
    const byDay = Map.groupBy(articles.filter((a) => a.seenAt !== null), (a) => dayOf(a.seenAt ?? 0));
    this.sql("DELETE FROM days WHERE story = ? AND day >= ?").run(id, dayOf(since));
    for (const [day, reports] of byDay) {
      if (endOf(day) <= since) continue;
      this.sql("INSERT OR REPLACE INTO days VALUES (?, ?, ?)").run(day, id, reach(reports, new Set(reports.map((a) => a.country).filter(Boolean)).size));
    }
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

/** An outlet that reports a story again on another day counts for that day too. */
const onePerOutletADay = (articles: Article[]): Article[] =>
  [...Map.groupBy(articles, (a) => dayOf(a.seenAt ?? 0)).values()].flatMap(onePerOutlet).sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));

/** When enough outlets in enough countries had reported a story, or null if they have not. */
function bigSince(articles: Article[], { outlets, countries }: Bar): number | null {
  const [from, places] = [new Set<string>(), new Set<string>()];
  for (const { domain, country, seenAt } of articles.toReversed()) {
    from.add(domain);
    if (country) places.add(country);
    if (from.size >= outlets && places.size >= countries) return seenAt;
  }
  return null;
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
