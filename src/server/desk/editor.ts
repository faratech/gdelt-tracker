import { idOf } from "../../shared/links.ts";
import type { ReportPreview } from "../../shared/reports.ts";
import { DAY, HOUR, MINUTE } from "../../shared/time.ts";
import type { Article } from "../../shared/types.ts";
import type { Editions } from "./editions.ts";
import { candidates, editionKey } from "./evidence.ts";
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
  private readonly attempted = new Map<string, number>();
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
    for (const [id, at] of this.attempted) if (at < now - HOUR) this.attempted.delete(id);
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
    let fresh: string | undefined;
    let changed: string | undefined;
    for (const [id, articles] of this.active) {
      if (now - (this.attempted.get(id) ?? -Infinity) < 10 * MINUTE) continue;
      const previous = current.get(id);
      if (previous) {
        if (!changed && now - previous.checked >= 5 * MINUTE && previous.key !== editionKey(candidates(articles))) changed = id;
      } else if (!fresh && articles.length >= 3) fresh = id;
      if (fresh && changed) break;
    }
    const id = this.preferUpdate ? changed ?? fresh : fresh ?? changed;
    if (!id || !editions.reserve(now, perHour)) return;
    this.preferUpdate = id !== changed;
    this.attempted.set(id, now);
    this.running = true;
    try {
      await desk.request(id, this.active.get(id)!);
    } finally {
      this.running = false;
    }
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }
}
