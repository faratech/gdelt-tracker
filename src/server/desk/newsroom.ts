import { slugOf } from "../../shared/links.ts";
import { fullCount, sections, type NewsReport, type ReportSource } from "../../shared/reports.ts";
import { HOUR, MINUTE } from "../../shared/time.ts";
import type { Article } from "../../shared/types.ts";
import { Cache } from "../cache.ts";
import { NewsError } from "../gdelt.ts";
import type { DelayReason, Edition, Editions } from "./editions.ts";
import { candidates, collectEvidence, editionKey } from "./evidence.ts";
import { publication } from "./publisher.ts";
import type { Read } from "./reading.ts";
import { Unpublished, type WriteReport } from "./writer.ts";

export interface DeskOptions {
  editions: Editions;
  read: Read;
  write: WriteReport;
  allowed: (source: Pick<Article, "url" | "domain">) => boolean;
  now?: () => number;
  rejected?: (category: string) => void;
}

const busy = () => new NewsError("upstream_busy", "The news desk is busy. Try again shortly.", 15);
const isBody = (source: ReportSource) => source.access === "article" || source.access === "passages";
const HISTORY = 12;

export class NewsDesk {
  private readonly options: DeskOptions;
  private readonly pending = new Map<string, Promise<NewsReport | null>>();
  private readonly privateReports: Cache<NewsReport>;
  private readonly unavailable: Cache<"empty" | "failed" | "busy" | "interrupted">;
  private readonly now: () => number;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(options: DeskOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.privateReports = new Cache(96, this.now);
    this.unavailable = new Cache(512, this.now);
  }

  private visible(report: NewsReport): boolean {
    return report.sources.every(this.options.allowed) && report.updates.every((u) => u.sources.every(this.options.allowed));
  }

  get(id: string): NewsReport | null {
    const result = this.options.editions.get(id);
    return result && this.visible(result.report) ? result.report : null;
  }

  latest(limit: number): NewsReport[] {
    return this.options.editions.latest(limit + 10).filter((r) => this.visible(r)).slice(0, limit);
  }

  /** Background scheduling and article requests must compare the same set. */
  sources(articles: Article[]): Article[] {
    return candidates(articles.filter((a) => this.options.allowed(a) && publication(a.url)), 24);
  }

  /** A failed refresh gives the reader the last good story. The editor
   * still needs to distinguish missing evidence from a provider interruption. */
  delay(key: string): DelayReason {
    const issue = this.unavailable.get(key, 5 * MINUTE);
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
    if (job) return job;
    const record = id ? this.options.editions.get(id) : null;
    const last = record && this.visible(record.report) ? record : null;
    if (!selected.length) return last?.report ?? null;
    if (last && last.key === key && this.now() - last.report.checkedAt < HOUR) return last.report;
    if (!id) {
      const cached = this.privateReports.get(key, 30 * MINUTE);
      if (cached && this.visible(cached)) return cached;
    }
    const problem = this.unavailable.get(key, 5 * MINUTE);
    if (problem === "empty") return last?.report ?? null;
    if (problem && this.unavailable.get(key, MINUTE)) {
      if (last) return last.report;
      if (problem === "failed") throw new Unpublished("recent_failure");
      throw busy();
    }
    if (this.pending.size >= 5) {
      if (last) return last.report;
      throw busy();
    }
    before?.();
    // On a retry, keep the lead and newest report but sample other outlets
    // before repeating the same failed mix. The selection key stays stable.
    if (round && selected.length > 6) {
      const shift = (round * 4) % (selected.length - 2);
      selected.push(...selected.splice(2, shift));
    }
    const task = this.prepare(id, key, selected, last).catch((error: unknown) => {
      this.options.rejected?.(error instanceof Unpublished ? error.category : error instanceof NewsError ? error.code : "internal");
      this.unavailable.set(key, error instanceof Unpublished ? "failed" : error instanceof NewsError && error.code === "upstream_busy" ? "busy" : "interrupted");
      if (last && this.visible(last.report)) return last.report;
      throw error;
    }).finally(() => this.pending.delete(lock));
    this.pending.set(lock, task);
    return task;
  }

  private async prepare(id: string | null, key: string, selected: Article[], last: Edition | null): Promise<NewsReport | null> {
    if (this.active >= 3) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
    try {
      const { read, write, allowed, editions } = this.options;
      const material = await collectEvidence(selected, (a) => allowed(a) ? read(a) : Promise.resolve(null));
      const previous = last?.report ?? null;
      const bodies = material.filter((m) => isBody(m.source));
      if (bodies.length < (previous && fullCount(previous.sources) > 1 ? 2 : 1)) {
        this.unavailable.set(key, "empty");
        return previous && this.visible(previous) ? previous : null;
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
      const draft = fresh.size ? await write(material, previous, fresh) : null;
      if (!valid()) return null;
      const now = this.now();
      let report: NewsReport;
      if (!draft) {
        if (!previous) return null;
        report = { ...previous, checkedAt: now };
      } else {
        const { body, change } = draft;
        if (previous && !change) throw new NewsError("upstream_failed", "The new information could not be confirmed.");
        const used = new Set(Object.keys(sections).flatMap((k) => body[k as keyof typeof sections].flatMap((p) => p.sources)));
        const sources = material.map((m) => m.source);
        const updates = change ? [
          { text: change.text, at: now, sources: sources.filter((s) => change.sources.includes(s.id)) },
          ...(previous?.updates ?? []),
        ].slice(0, HISTORY) : [];
        report = {
          ...body, id, ...(id && { slug: previous?.slug ?? slugOf(body.headline) }), sources: sources.filter((s) => used.has(s.id)), updates,
          publishedAt: previous?.publishedAt ?? now, updatedAt: now, checkedAt: now, version: (previous?.version ?? 0) + 1,
        };
      }
      if (id) editions.save({ report, key, fingerprints });
      else this.privateReports.set(key, report);
      this.unavailable.delete(key);
      return report;
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}
