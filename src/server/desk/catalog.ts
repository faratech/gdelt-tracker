import type { DatabaseSync } from "node:sqlite";
import { opening, paragraphsOf, type NewsReport } from "../../shared/reports.ts";
import { isSection, sectionsOf, type Section } from "../../shared/sections.ts";
import { NewsError } from "../gdelt.ts";
import { toIndexed } from "../match.ts";

export interface CatalogFilter {
  q?: string;
  section?: Section;
  before?: string;
  after?: string;
}

export interface CatalogPage {
  filter: CatalogFilter;
  reports: NewsReport[];
  older?: string;
  newer?: string;
}

function cursor(value: string): [number, number] {
  const [time, doc] = value.split("-").map(Number);
  if (!/^\d{1,16}-\d{1,16}$/u.test(value) || !time || !doc || !Number.isSafeInteger(time) || !Number.isSafeInteger(doc)) {
    throw new NewsError("bad_request", "This page link is invalid.");
  }
  return [time, doc];
}

/** The unfiltered publication keeps the ranked front page. A permalink
 * with a search, section or page anchor always uses publication time. */
export function catalogFilter(params: URLSearchParams): CatalogFilter | undefined {
  const section = params.get("section");
  if (section !== null && !isSection(section)) throw new NewsError("bad_request", "Unknown news section.");
  const q = params.get("q")?.normalize("NFC").replace(/[\s\p{C}]+/gu, " ").trim();
  if (q && q.length > 200) throw new NewsError("bad_request", "Use up to 200 characters for an article search.");
  const before = params.get("before"), after = params.get("after");
  if (before !== null && after !== null) throw new NewsError("bad_request", "Choose a single direction.");
  if (before !== null) cursor(before);
  if (after !== null) cursor(after);
  if (!section && !q && !before && !after && params.get("view") !== "latest") return;
  return { ...(q && { q }), ...(section && { section }), ...(before && { before }), ...(after && { after }) };
}

export function catalogPath(filter: CatalogFilter): string {
  const p = new URLSearchParams();
  if (filter.section) p.set("section", filter.section);
  if (filter.q) p.set("q", filter.q);
  if (!p.size) p.set("view", "latest");
  if (filter.before) p.set("before", filter.before);
  if (filter.after) p.set("after", filter.after);
  return "/reports?" + p;
}

export function articleSections(report: NewsReport): Section[] {
  if (report.subjects?.length) return report.subjects;
  const base = sectionsOf(report.sources);
  if (base.length) return base;
  const lead = opening(report).summary.text;
  const own = sectionsOf([{ title: report.headline + " " + lead, url: "" }]);
  return own.length ? own : ["world"];
}

/** Literal terms and quoted phrases. Operators and special characters
 * from a reader's query cannot become instructions to SQLite. */
function query(text: string): string {
  const terms = new Set<string>();
  for (const part of text.replace(/[“”]/gu, '"').matchAll(/"([^"]*)"|[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)) {
    const words = toIndexed(part[1] ?? part[0]).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu);
    if (words?.length) terms.add('"' + words.join(" ") + '"');
  }
  return [...terms].join(" AND ");
}

/** Only the current public headline, standfirst and original body copy
 * are searchable. Neither publisher prose nor historical errors are
 * indexed. A stable integer key keeps page boundaries unambiguous. */
export class Catalog {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS published (
        doc INTEGER PRIMARY KEY, story TEXT UNIQUE NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
        updated INTEGER NOT NULL, version INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS published_time ON published(updated DESC, doc DESC);
      CREATE TABLE IF NOT EXISTS filing (
        doc INTEGER NOT NULL REFERENCES published(doc) ON DELETE CASCADE,
        section TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(doc, section)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS section_time ON filing(section, updated DESC, doc DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS published_words USING fts5(
        headline, deck, body, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 2 categories 'L* M* N* Co'"
      );
    `);
    // Upgrade an existing installation without fetching a single source.
    // Bound memory even for a large archive and leave completed batches
    // intact if a migration is interrupted.
    const missing = db.prepare(`SELECT e.rowid AS position,e.report FROM editions e
      LEFT JOIN published p ON p.story=e.id
      WHERE e.rowid>? AND (p.doc IS NULL OR p.updated!=e.updated) ORDER BY e.rowid LIMIT 100`);
    let last = 0;
    for (;;) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const rows = missing.all(last);
        for (const row of rows) {
          this.index(JSON.parse(String(row.report)));
          last = Number(row.position);
        }
        db.exec("COMMIT");
        if (rows.length < 100) break;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
  }

  /** Called inside the edition transaction. A routine recheck leaves
   * both the text index and the order of the published pages unchanged. */
  index(report: NewsReport): void {
    const row = this.db.prepare(`INSERT INTO published(story, updated, version) VALUES(?,?,?)
      ON CONFLICT(story) DO UPDATE SET updated=excluded.updated, version=excluded.version
      WHERE published.updated!=excluded.updated OR published.version!=excluded.version RETURNING doc`)
      .get(report.id, report.updatedAt, report.version);
    if (!row) return;
    const id = Number(row.doc);
    this.db.prepare("DELETE FROM filing WHERE doc=?").run(id);
    const file = this.db.prepare("INSERT INTO filing VALUES(?,?,?)");
    for (const section of articleSections(report)) file.run(id, section, report.updatedAt);
    this.db.prepare("INSERT OR REPLACE INTO published_words(rowid,headline,deck,body) VALUES(?,?,?,?)").run(
      id, toIndexed(report.headline), toIndexed(report.summary?.text ?? ""), toIndexed(paragraphsOf(report).map((p) => p.text).join("\n")),
    );
  }

  expire(before: number): void {
    this.db.prepare("DELETE FROM published_words WHERE rowid IN (SELECT doc FROM published WHERE updated < ?)").run(before);
  }

  browse(filter: CatalogFilter, limit: number, visible: (id: string) => NewsReport | null): CatalogPage {
    const { section, q, before, after } = filter;
    const needle = q && query(q);
    if (q && !needle) return { filter, reports: [] };
    const joins: string[] = [], tests: string[] = [];
    const args: (number | string)[] = [];
    if (section) {
      joins.push("JOIN filing f ON f.doc=p.doc");
      tests.push("f.section=?");
      args.push(section);
    }
    if (needle) {
      joins.push("JOIN published_words ON published_words.rowid=p.doc");
      tests.push("published_words MATCH ?");
      args.push(needle);
    }
    const source = section ? "f" : "p";
    const order = after ? "ASC" : "DESC";
    if (before || after) {
      tests.push(`(${source}.updated, ${source}.doc) ${after ? ">" : "<"} (?,?)`);
      args.push(...cursor((before ?? after)!));
    }
    const sql = `SELECT p.story,p.updated,p.doc FROM published p ${joins.join(" ")}
      ${tests.length ? "WHERE " + tests.join(" AND ") : ""}
      ORDER BY ${source}.updated ${order}, ${source}.doc ${order}`;
    const rows: { report: NewsReport; cursor: string }[] = [];
    // Apply removals before deciding if there is a further page. Neither
    // hidden article totals nor the IDs of removed stories are exposed.
    for (const hit of this.db.prepare(sql).iterate(...args)) {
      const report = visible(String(hit.story));
      if (!report) continue;
      rows.push({ report, cursor: `${hit.updated}-${hit.doc}` });
      if (rows.length > limit) break;
    }
    const extra = rows.length > limit;
    if (extra) rows.pop();
    if (after) rows.reverse();
    return {
      filter, reports: rows.map((row) => row.report),
      older: (after || extra) ? rows.at(-1)?.cursor : undefined,
      newer: (before || (after && extra)) ? rows[0]?.cursor : undefined,
    };
  }
}
