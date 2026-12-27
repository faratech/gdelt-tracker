import { idOf, slugOf } from "../../shared/links.ts";
import { fullCount, paragraphsOf, type NewsReport, type ReportSource } from "../../shared/reports.ts";
import { HOUR, MINUTE } from "../../shared/time.ts";
import type { Article } from "../../shared/types.ts";
import { Cache } from "../cache.ts";
import { NewsError } from "../gdelt.ts";
import type { CatalogFilter, CatalogPage } from "./catalog.ts";
import type { Section } from "../../shared/sections.ts";
import type { DelayReason, Edition, Editions } from "./editions.ts";
import { candidates, collectEvidence, editionKey } from "./evidence.ts";
import { located, type PlaceIndex } from "./location.ts";
import { publication } from "./publisher.ts";
import type { Read } from "./reading.ts";
import { Unpublished, type WriteReport } from "./writer.ts";

export interface DeskOptions {
  editions: Editions;
  read: Read;
  write: WriteReport;
  allowed: (source: Pick<Article, "url" | "domain">) => boolean;
  now?: () => number;
  places?: () => PlaceIndex | undefined;
  subjects?: (sources: Article[]) => Section[];
  rejected?: (category: string) => void;
}

const busy = () => new NewsError("upstream_busy", "The news desk is busy. Try again shortly.", 15);
const isBody = (source: ReportSource) => source.access === "article" || source.access === "passages";
const HISTORY = 12;
const attemptKey = (id: string | null, key: string) => `${id ?? ""}:${key}`;

export class NewsDesk {
  private readonly options: DeskOptions;
  private readonly pending = new Map<string, { key: string; task: Promise<NewsReport | null> }>();
  private readonly privateReports: Cache<NewsReport>;
  private readonly observed: Cache<{ key: string; ids: Set<string> }>;
  private readonly unavailable: Cache<"empty" | "failed" | "busy" | "interrupted">;
  private readonly now: () => number;
  private active = 0;
  private presentationPlaces?: PlaceIndex;
  private presentations = new WeakMap<NewsReport, NewsReport>();
  private readonly waiting: (() => void)[] = [];

  constructor(options: DeskOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.privateReports = new Cache(96, this.now);
    this.observed = new Cache(256, this.now);
    this.unavailable = new Cache(512, this.now);
  }

  private visible(report: NewsReport): boolean {
    return report.sources.every(this.options.allowed) && report.updates.every((u) =>
      u.sources.every(this.options.allowed) && (u.earlierSources ?? []).every(this.options.allowed));
  }

  /** Cache geographic labels by immutable edition and GKG snapshot.
   * A late-arriving location can enrich an old headline without changing
   * the article, its timestamps, or its update history. */
  private present(report: NewsReport): NewsReport {
    if (report.location !== undefined) return report;
    const places = this.options.places?.();
    if (this.presentationPlaces !== places) {
      this.presentationPlaces = places;
      this.presentations = new WeakMap();
    }
    const known = this.presentations.get(report);
    if (known) return known;
    const result = located(report, places);
    this.presentations.set(report, result);
    return result;
  }

  get(id: string, force = false): NewsReport | null {
    const result = this.options.editions.get(id, force);
    return result && this.visible(result.report) ? this.present(result.report) : null;
  }

  latest(limit: number): NewsReport[] {
    return this.browse({}, limit).reports;
  }

  browse(filter: CatalogFilter, limit = 20): CatalogPage {
    return this.options.editions.browse(filter, limit, (id) => this.get(id));
  }

  /** Background scheduling and article requests must compare the same set. */
  sources(articles: Article[]): Article[] {
    // Fingerprint the whole eligible group. Limit network reads separately
    // so a new outlet beyond the first 24 can trigger an update as well.
    return candidates(articles.filter((a) => this.options.allowed(a) && publication(a.url)), articles.length);
  }

  private readingOrder(id: string | null, selected: Article[], last: Edition | null, round: number): Article[] {
    let pool = selected;
    if (id && last) {
      const seen = this.observed.get(id, 24 * HOUR);
      // After a restart fall back to the durable digests of articles read.
      const known = seen?.key === last.key ? seen.ids : new Set(Object.keys(last.fingerprints));
      const cited = new Set(last.report.sources.filter(isBody).map((s) => s.id));
      const anchors = selected.filter((a) => cited.has(idOf(a.url)));
      const arrivals = selected.filter((a) => !known.has(idOf(a.url)))
        .sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));
      // Compare new coverage with a previously cited article first. A wire
      // copy then collapses into evidence already checked, at no model cost.
      pool = [...new Set([...anchors.slice(0, 1), ...arrivals.slice(0, 4), ...anchors.slice(1, 2), ...arrivals, ...selected])];
    }
    if (round && pool.length > 6) {
      const shift = (round * 4) % (pool.length - 2);
      pool = [...pool.slice(0, 2), ...pool.slice(2 + shift), ...pool.slice(2, 2 + shift)];
    }
    return pool.slice(0, 24);
  }

  /** A failed refresh gives the reader the last good story. The editor
   * still needs to distinguish missing evidence from a provider interruption. */
  delay(id: string, key: string): DelayReason {
    const issue = this.unavailable.get(attemptKey(id, key), 5 * MINUTE);
    if (issue === "empty") return "sources";
    return issue === "failed" ? "review" : "provider";
  }

  /** Give the reader a published edition immediately while a newer set of
   * sources is checked. Other readers waiting for the first edition share it. */
  async open(id: string, articles: Article[], reserve: () => void): Promise<{ report: NewsReport | null; checking?: boolean }> {
    const previous = this.get(id);
    if (!previous) return { report: await this.request(id, articles, reserve) };
    const work = this.request(id, articles, reserve).catch(() => this.get(id));
    if (!this.pending.has(id)) return { report: await work };
    // request() owns the shared promise until validation and storage finish.
    void work;
    return { report: previous, checking: true };
  }

  /** An unfiltered story has a stable public ID. Search results and any
   * reader-specific selections only share an ephemeral, content-keyed cache. */
  async request(id: string | null, articles: Article[], before?: () => void, round = 0): Promise<NewsReport | null> {
    const selected = this.sources(articles);
    const key = editionKey(selected);
    const lock = id ?? `selection:${key}`;
    const job = this.pending.get(lock);
    if (job) {
      if (job.key === key) return job.task;
      // A newer selection must compare against the outcome of the active
      // check. All readers with that selection share one follow-up job.
      const follow = () => this.request(id, articles, before, round);
      return job.task.then(follow, follow);
    }
    const record = id ? this.options.editions.get(id) : null;
    const last = record && this.visible(record.report) ? { ...record, report: this.present(record.report) } : null;
    if (!selected.length) return last?.report ?? null;
    if (last && last.key === key && this.now() - last.report.checkedAt < HOUR) return last.report;
    if (!id) {
      const cached = this.privateReports.get(key, 30 * MINUTE);
      if (cached && this.visible(cached)) return cached;
    }
    const attempt = attemptKey(id, key);
    const problem = this.unavailable.get(attempt, 5 * MINUTE);
    if (problem === "empty") return last?.report ?? null;
    if (problem && this.unavailable.get(attempt, MINUTE)) {
      if (last) return last.report;
      if (problem === "failed") throw new Unpublished("recent_failure");
      throw busy();
    }
    if (this.pending.size >= 5) {
      if (last) return last.report;
      throw busy();
    }
    before?.();
    const task = this.prepare(id, key, selected, last, round, record?.report.updatedAt ?? 0).catch((error: unknown) => {
      this.options.rejected?.(error instanceof Unpublished ? error.category : error instanceof NewsError ? error.code : "internal");
      this.unavailable.set(attempt, error instanceof Unpublished ? "failed" : error instanceof NewsError && error.code === "upstream_busy" ? "busy" : "interrupted");
      // An operator can correct or remove a story on another connection
      // while the provider is working. Never resurrect a captured edition.
      const current = id ? this.get(id, true) : null;
      if (current || last) return current;
      throw error;
    }).finally(() => this.pending.delete(lock));
    this.pending.set(lock, { key, task });
    return task;
  }

  private async prepare(id: string | null, key: string, selected: Article[], last: Edition | null, round: number, expected: number): Promise<NewsReport | null> {
    if (this.active >= 3) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      const { read, write, allowed, editions } = this.options;
      const pool = this.readingOrder(id, selected, last, round);
      const material = await collectEvidence(pool, (a) => allowed(a) ? read(a) : Promise.resolve(null));
      const previous = last?.report ?? null;
      const bodies = material.filter((m) => isBody(m.source));
      if (bodies.length < (previous && fullCount(previous.sources) > 1 ? 2 : 1)) {
        this.unavailable.set(attemptKey(id, key), "empty");
        return id ? this.get(id, true) : null;
      }
      const valid = () => material.every((e) => allowed(e.source)) && (!previous || this.visible(previous));
      if (!valid()) return null;
      // A new headline or wire reprint by itself is not an update.
      const considered = new Set(Object.values(last?.fingerprints ?? {}));
      const fresh = new Set(bodies.filter((m) => !considered.has(m.fingerprint)).map((m) => m.source.id));
      const fingerprints = Object.fromEntries([
        ...Object.entries(last?.fingerprints ?? {}).filter(([id]) => !bodies.some((m) => m.source.id === id)),
        ...bodies.map((m) => [m.source.id, m.fingerprint]),
      ].slice(-96));
      const draft = fresh.size ? await write(material, previous, fresh, selected.map((a) => a.title), this.options.places?.()) : null;
      if (!valid()) return null;
      const now = this.now();
      let report: NewsReport;
      if (!draft) {
        if (!previous) return null;
        report = { ...previous, checkedAt: now };
      } else {
        const { body, change } = draft;
        if (previous && !change) throw new NewsError("upstream_failed", "The new information could not be confirmed.");
        const used = new Set(paragraphsOf(body).flatMap((p) => p.sources));
        const sources = material.map((m) => m.source);
        const updates = change ? [
          { text: change.text, at: now, sources: sources.filter((s) => change.sources.includes(s.id)) },
          ...(previous?.updates ?? []),
        ].filter((entry, index) => index < HISTORY || ("correction" in entry && entry.correction)) : [];
        report = {
          ...body, location: body.location ?? null, id, ...(id && this.options.subjects && { subjects: this.options.subjects(selected) }),
          ...(id && { slug: previous?.slug ?? slugOf(body.headline) }), sources: sources.filter((s) => used.has(s.id)), updates,
          publishedAt: previous?.publishedAt ?? now, updatedAt: now, checkedAt: now, version: (previous?.version ?? 0) + 1,
        };
      }
      if (id) {
        if (!editions.save({ report, key, fingerprints }, expected)) return this.get(id);
        this.observed.set(id, { key, ids: new Set(selected.map((a) => idOf(a.url))) });
      } else this.privateReports.set(key, report);
      this.unavailable.delete(attemptKey(id, key));
      return report;
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}
