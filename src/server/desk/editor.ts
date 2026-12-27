import { idOf } from "../../shared/links.ts";
import { opening, type ReportPreview } from "../../shared/reports.ts";
import { DAY, HOUR, MINUTE } from "../../shared/time.ts";
import type { Article, DeskCoverage } from "../../shared/types.ts";
import type { FreeQuota, Priority } from "../freeQuota.ts";
import { NewsError } from "../gdelt.ts";
import { inTurns } from "../top.ts";
import { Unpublished } from "./writer.ts";
import type { DelayReason, Editions } from "./editions.ts";
import { editionKey } from "./evidence.ts";
import type { NewsDesk } from "./newsroom.ts";

interface Options {
  desk: NewsDesk;
  editions: Editions;
  idFor: (name: string) => string | null;
  perHour: number | null;
  quota?: FreeQuota;
  days: number;
  now?: () => number;
}

interface Story {
  id: string;
  articles: Article[];
  top: boolean;
  lead: boolean;
  key?: string;
}
interface Job {
  story: Story;
  key: string;
  priority: Priority;
  failures: number;
  rotate: boolean;
  rank: number;
}

const SLOTS = 2;
const retryMinutes: Record<DelayReason, number[]> = {
  provider: [1, 3, 10, 20, 60], review: [3, 12, 30, 60], sources: [60],
};

/** Follow the current front page and sections. A refresh replaces any stale
 * queued jobs. Alternate updates and new stories so neither can starve. */
export class Editor {
  private readonly options: Options;
  private readonly now: () => number;
  private readonly active = new Map<string, Story>();
  private readonly ids = new Map<string, string>();
  private timer?: NodeJS.Timeout;
  private preferUpdate = true;
  private readonly running = new Set<string>();
  private wakeAt = Infinity;
  private front = 0;
  private frontRuns = 0;
  private indexed?: Promise<void>;
  private closed = false;

  constructor(options: Options) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  accept(stories: Article[][], topCount = stories.length, sectionLeads = 0): void {
    this.indexed = undefined;
    this.active.clear();
    this.ids.clear();
    this.front = 0;
    for (const [index, group] of stories.entries()) {
      if (!group.length) continue;
      const id = this.options.idFor(idOf(group[0]!.url));
      if (!id || this.active.has(id)) continue;
      const top = index < topCount;
      if (top) this.front++;
      const lead = !top && index < topCount + sectionLeads;
      this.active.set(id, { id, articles: group, top, lead });
      // Like toStory(), use the oldest visible report for the list link.
      const key = idOf(group.at(-1)!.url);
      if (this.options.idFor(key) === id) this.ids.set(key, id);
    }
    const now = this.now();
    if (this.options.days) this.options.editions.expire(now - this.options.days * DAY);
    this.schedule(250);
  }

  articles(id: string): Article[] | undefined {
    return this.active.get(id)?.articles;
  }

  /** This read never fetches a publisher page or schedules a model request. */
  preview(key: string): ReportPreview | undefined {
    const id = this.ids.get(key);
    return id ? this.edition(id) : undefined;
  }

  edition(id: string): ReportPreview | undefined {
    const r = this.options.desk.get(id);
    if (!r?.happened.length) return;
    return {
      id, slug: r.slug, headline: r.headline, lead: opening(r).summary.text, version: r.version,
      updatedAt: r.updatedAt, sourceCount: r.sources.length, ...(r.location && { location: r.location.text }),
    };
  }

  /** Keep comparison and writing links tied to the same live group,
   * even before the first public article has been published. */
  storyIds(stories: Article[][]): Record<string, string> {
    const ids: Record<string, string> = {};
    for (const group of stories) {
      if (!group.length) continue;
      const key = idOf(group.at(-1)!.url);
      const current = this.ids.get(key);
      if (current && current !== key) ids[key] = current;
    }
    return ids;
  }

  previews(stories: Article[][]): Record<string, ReportPreview> {
    const result: Record<string, ReportPreview> = {};
    for (const group of stories) {
      if (!group.length) continue;
      const key = idOf(group.at(-1)!.url);
      const preview = this.preview(key);
      if (preview) result[key] = preview;
    }
    return result;
  }

  /** Only aggregate public progress. Never expose account details, private
   * selections, draft contents, or individual publisher failures. */
  coverage(): DeskCoverage {
    let published = 0, checking = 0, queued = 0, waiting = 0, updating = 0, latest = 0;
    const picks = { total: 0, published: 0, latest: 0 };
    const now = this.now();
    const attempts = this.options.editions.attempted(now);
    for (const { id, top, lead, key } of this.active.values()) {
      if (!top && !lead) continue;
      const report = this.options.desk.get(id);
      if (lead) {
        picks.total++;
        if (report) {
          picks.published++;
          picks.latest = Math.max(picks.latest, report.updatedAt);
        }
        continue;
      }
      if (report) {
        published++;
        latest = Math.max(latest, report.updatedAt);
        if (this.running.has(id)) updating++;
      } else if (this.running.has(id)) checking++;
      else {
        const last = attempts.get(id);
        if (this.options.perHour === 0 || key === "" || (last && last.key === key && last.retryAt > now)) waiting++;
        else queued++;
      }
    }
    return { top: this.front, published, checking, queued, waiting, updating, latest, ...(picks.total && { picks }) };
  }

  /** Match the order on the home page. Section articles and stories no
   * longer on the front page remain accessible below current coverage. */
  frontPage() {
    const { desk } = this.options;
    const front = [...this.active.values()].flatMap(({ id, top, lead }) => top || lead ? desk.get(id) ?? [] : []);
    const present = new Set(front.map((report) => report.id));
    const more = desk.latest(front.length + 12).filter((r) => !present.has(r.id)).slice(0, 12);
    return [...front, ...more];
  }

  private schedule(delay: number): void {
    if (this.closed || this.options.perHour === 0 || this.running.size >= SLOTS || !this.active.size) return;
    const at = this.now() + delay;
    if (at >= this.wakeAt) return;
    this.wakeAt = at;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.wakeAt = Infinity;
      void this.work().catch(() => {
        console.warn("The latest edition could not be prepared.");
        this.schedule(MINUTE);
      });
    }, delay).unref();
  }

  /** Ranking can supply thousands of records per edition. Yield to incoming
   * traffic while indexing the groups and share the work between workers. */
  private *index(): Generator<void> {
    for (const story of this.active.values()) {
      if (this.closed) return;
      const selected = this.options.desk.sources(story.articles);
      story.key = selected.length ? editionKey(selected) : "";
      yield;
    }
  }

  /** Every top story gets a first pass before repeats or section-only work.
   * A changed selection bypasses an old failure's cooldown immediately. */
  private jobs(now: number): Job[] {
    const { editions } = this.options;
    const current = editions.recent(now - 7 * DAY);
    const attempts = editions.attempted(now);
    const jobs: Job[] = [];
    for (const story of this.active.values()) {
      const { id, top, lead, key } = story;
      if (this.running.has(id)) continue;
      if (!key) continue;
      const previous = current.get(id);
      const reread = previous?.key === key;
      if (reread && ((!top && !lead) || now - previous.checked < HOUR)) continue;
      const last = attempts.get(id);
      const same = last?.key === key;
      if (same && now < last.retryAt) continue;
      const failures = same ? last.failures : 0;
      // Give unpublished section leads a chance to catch up after the
      // front page. Deep section coverage uses only surplus capacity.
      const priority = !top && !lead ? "section" : previous ? "update" : top ? "front" : "lead";
      // A retry takes its place behind new assignments of the same type.
      // Give first editions and changed stories alternating turns so that
      // a rejected draft cannot stall the rest of the front page.
      let rank: number;
      if (reread) rank = 9;
      else if (lead) rank = 4 + failures;
      else if (!top) rank = 10 + failures;
      else if (previous) rank = this.preferUpdate && !failures ? 0 : 3;
      else rank = failures ? 2 : 1;
      jobs.push({ story, key, priority, failures, rank, rotate: same && last.reason === "review" });
    }
    // During a sustained news cycle, make room for a section lead
    // after four front-page checks once every new story has had a turn.
    if (this.frontRuns >= 4 && !jobs.some((job) => job.priority === "front" && !job.failures)) {
      const lead = jobs.find((job) => job.story.lead && job.rank === 4);
      if (lead) lead.rank = -1;
    }
    return jobs.sort((a, b) => a.rank - b.rank);
  }

  async work(): Promise<void> {
    const { editions, desk, perHour, quota } = this.options;
    if (this.closed || this.running.size >= SLOTS || perHour === 0 || !this.active.size) return;
    const index = this.indexed ??= inTurns(this.index());
    await Promise.all([quota?.refresh(), index]);
    if (index !== this.indexed) return;
    // An edition, another worker, or shutdown may have arrived during I/O.
    if (this.closed || this.running.size >= SLOTS) return;
    const now = this.now();
    let delay = MINUTE;
    const jobs = this.jobs(now);
    const untried = jobs.filter((job) => job.priority === "front" && !job.failures).length;
    const waits = new Map<Priority, number>();
    const job = jobs.find(({ priority }) => {
      const wait = waits.get(priority) ?? quota?.wait(priority, this.front, this.running.size, untried, untried > 0) ?? 0;
      waits.set(priority, wait);
      if (wait > 0) delay = Math.min(delay, wait);
      return !wait;
    });
    if (!job) return this.schedule(Math.max(250, delay));
    const { story: { id, articles }, key, failures, priority } = job;
    if (!editions.reserve(now, perHour, id, key)) return this.schedule(MINUTE);
    if (job.story.top) {
      this.preferUpdate = priority === "front";
      this.frontRuns++;
    } else if (job.story.lead) this.frontRuns = 0;
    this.running.add(id);
    this.schedule(500);
    let issue: DelayReason | undefined;
    try {
      const result = await desk.request(id, articles, undefined, job.rotate ? failures : 0);
      if (!result) issue = "sources";
      else if (result.checkedAt < now || (!this.closed && editions.get(id)?.key !== key)) issue = desk.delay(id, key);
    } catch (error) {
      if (!(error instanceof NewsError)) throw error;
      issue = error instanceof Unpublished ? "review" : "provider";
    } finally {
      this.running.delete(id);
      if (!this.closed && issue) {
        const intervals = retryMinutes[issue];
        const minutes = intervals[Math.min(failures, intervals.length - 1)]!;
        editions.defer(id, failures + 1, issue, this.now() + minutes * MINUTE);
      }
      this.schedule(250);
    }
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }
}
