import { idOf } from "../../shared/links.ts";
import type { ReportPreview } from "../../shared/reports.ts";
import { DAY, HOUR, MINUTE } from "../../shared/time.ts";
import type { Article } from "../../shared/types.ts";
import type { Editions } from "./editions.ts";
import { editionKey } from "./evidence.ts";
import type { NewsDesk } from "./newsroom.ts";

interface Options {
  desk: NewsDesk;
  editions: Editions;
  idFor: (name: string) => string | null;
  perHour: number;
  days: number;
  now?: () => number;
}

/** Follow the current front page and sections. A refresh replaces any stale
 * queued jobs. Alternate updates and new stories so neither can starve. */
export class Editor {
  private readonly options: Options;
  private readonly now: () => number;
  private readonly active = new Map<string, Article[]>();
  private readonly ids = new Map<string, string>();
  private timer?: NodeJS.Timeout;
  private preferUpdate = true;
  private running = false;
  private closed = false;

  constructor(options: Options) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  accept(stories: Article[][]): void {
    this.active.clear();
    this.ids.clear();
    for (const group of stories) {
      if (!group.length) continue;
      const id = this.options.idFor(idOf(group[0]!.url));
      if (!id || this.active.has(id)) continue;
      this.active.set(id, group);
      // Like toStory(), use the oldest visible report for the list link.
      const key = idOf(group.at(-1)!.url);
      if (this.options.idFor(key) === id) this.ids.set(key, id);
    }
    const now = this.now();
    if (this.options.days) this.options.editions.expire(now - this.options.days * DAY);
    if (!this.running && !this.timer) this.schedule(5000);
  }

  articles(id: string): Article[] | undefined {
    return this.active.get(id);
  }

  /** This read never fetches a publisher page or schedules a model request. */
  previews(stories: Article[][]): Record<string, ReportPreview> {
    const result: Record<string, ReportPreview> = {};
    for (const group of stories) {
      if (!group.length) continue;
      const key = idOf(group.at(-1)!.url);
      const id = this.ids.get(key);
      if (!id) continue;
      const report = this.options.desk.get(id);
      const lead = report?.happened[0]?.text;
      if (report && lead) result[key] = { id, slug: report.slug, headline: report.headline, lead, version: report.version };
    }
    return result;
  }

  private schedule(delay: number): void {
    if (this.closed || !this.options.perHour) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.work().catch(() => console.warn("The latest edition could not be prepared."))
        .finally(() => this.schedule(Math.max(MINUTE, Math.floor(HOUR / this.options.perHour))));
    }, delay).unref();
  }

  async work(): Promise<void> {
    const { editions, desk, perHour } = this.options;
    if (this.closed || this.running || !perHour) return;
    const now = this.now();
    const current = editions.recent(now - 7 * DAY);
    const attempts = editions.attempted(now);
    type Job = { id: string; key: string; articles: Article[] };
    let fresh: Job | undefined;
    let changed: Job | undefined;
    for (const [id, articles] of this.active) {
      const last = attempts.get(id);
      if (last && now - last.at < 10 * MINUTE) continue;
      const previous = current.get(id);
      if (previous && (changed || now - previous.checked < 5 * MINUTE)) continue;
      if (!previous && (fresh || articles.length < 3)) continue;
      const selected = desk.sources(articles);
      if (!selected.length) continue;
      const key = editionKey(selected);
      // Do not let the same few unreadable or withheld stories take turns
      // exhausting the free allowance while other stories wait.
      if (previous?.key === key || last?.key === key) continue;
      if (previous) changed = { id, key, articles };
      else fresh = { id, key, articles };
      if (fresh && changed) break;
    }
    const job = this.preferUpdate ? changed ?? fresh : fresh ?? changed;
    if (!job || !editions.reserve(now, perHour, job.id, job.key)) return;
    this.preferUpdate = job !== changed;
    this.running = true;
    try {
      await desk.request(job.id, job.articles);
    } finally {
      this.running = false;
    }
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }
}
