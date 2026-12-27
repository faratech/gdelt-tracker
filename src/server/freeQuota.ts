import { DAY, MINUTE } from "../shared/time.ts";
import { NewsError } from "./gdelt.ts";

const RPM = 20;
const STANDARD = 3; // writer, copy editor and independent evidence decision
// One optional line edit and one unusable-response retry, plus a single
// writer revision and a separate full decision if the first check fails.
export const ARTICLE_CALL_LIMIT = STANDARD + 1 + 1 + 2;
const utcDay = (t: number) => Math.floor(t / DAY) * DAY;
export type Priority = "front" | "update" | "lead" | "section";

export interface FreeCallLog {
  callsSince(since: number): number[];
  recordCall(at: number): void;
  pausedUntil(): number;
  pauseUntil(time: number): void;
}

interface Counter {
  limit: number;
  remaining: number;
}

/** Only read the request counter. Do not log or return the provider's key
 * metadata, credit balances, labels or other account information. */
function daily(body: unknown): Counter | undefined {
  const d = (body as { data?: { free_model_daily_requests?: Counter } })?.data?.free_model_daily_requests;
  if (!d || !Number.isSafeInteger(d.limit) || d.limit < 0 || !Number.isSafeInteger(d.remaining) ||
      d.remaining < 0 || d.remaining > d.limit) return;
  return { limit: d.limit, remaining: d.remaining };
}

function resetAt(headers: Headers, now: number): number {
  const retry = headers.get("retry-after") ?? "";
  const delay = /^\d+$/u.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
  const epoch = Number(headers.get("x-ratelimit-reset"));
  const reset = epoch < 1e12 ? epoch * 1000 : epoch;
  return Math.max(...[delay, reset].filter((t) => Number.isFinite(t) && t > now), 0);
}

/** All calls, including reader summaries, review and repair, share the
 * provider's sliding minute. Only automatic jobs are paced across the day. */
export class FreeQuota {
  private readonly now: () => number;
  private readonly probe: () => Promise<unknown>;
  private log?: FreeCallLog;
  private calls: number[] = [];
  private date: number;
  private counter?: Counter;
  private probeAfter = 0;
  private pending?: Promise<void>;
  private pausedUntil = 0;

  constructor(probe: () => Promise<unknown>, now: () => number = Date.now) {
    this.probe = probe;
    this.now = now;
    this.date = utcDay(now());
  }

  persist(log: FreeCallLog): void {
    this.log = log;
    this.pausedUntil = Math.max(this.pausedUntil, log.pausedUntil());
    this.calls = log.callsSince(Math.min(this.date, this.now() - MINUTE));
  }

  private roll(now: number): void {
    if (utcDay(now) === this.date) return;
    this.date = utcDay(now);
    this.counter = undefined;
    this.probeAfter = 0;
    this.calls = this.calls.filter((t) => t > now - MINUTE);
  }

  /** A single lookup per active minute reconciles other apps' use of the
   * same account. Metadata outages never trigger paid routing. */
  async refresh(): Promise<void> {
    const now = this.now();
    this.roll(now);
    if (this.pending) return this.pending;
    if (now < this.probeAfter || now < this.pausedUntil) return;
    this.probeAfter = now + MINUTE;
    const before = this.calls.length;
    this.pending = this.probe().then((body) => {
      const value = daily(body);
      if (!value || this.date !== utcDay(now) || utcDay(this.now()) !== this.date) return;
      value.remaining = Math.max(0, value.remaining - (this.calls.length - before));
      this.counter = value;
    }).catch(() => { /* Keep the last good counter and count calls locally. */ })
      .finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private nextMinute(now: number, needed: number, rpm = RPM): number {
    // A partial recovery minute may be smaller than the reservation for
    // two simultaneous jobs. A nonnegative array index is not a deadline.
    if (needed > rpm) return MINUTE;
    const at = this.calls.at(-(rpm - needed + 1));
    return at === undefined ? 0 : Math.max(0, at + MINUTE - now);
  }

  /** Return milliseconds to wait before starting another background story.
   * Allow one whole front page to start ahead of the daily pace. Additional
   * section coverage spends surplus capacity once the front page is served. */
  wait(priority: Priority, front: number, running: number, missing = front, firstPass = false): number {
    const now = this.now();
    this.roll(now);
    if (this.pausedUntil > now) return this.pausedUntil - now;
    // Another app or a specific provider may be using the same minute.
    // After a cooldown, rebuild background throughput gradually. Readers
    // and in-flight checks can still use all the remaining slots.
    const rpm = this.pausedUntil ? Math.min(RPM, 10 + Math.floor((now - this.pausedUntil) / MINUTE)) : RPM;
    const minute = this.nextMinute(now, (running + 1) * ARTICLE_CALL_LIMIT, rpm);
    if (minute > 0) return minute;
    // Until a key snapshot is available, use the published lower tier.
    const { limit, remaining } = this.counter ?? {
      limit: 50, remaining: Math.max(0, 50 - this.calls.filter((t) => t >= this.date).length),
    };
    const left = this.date + DAY - now;
    if (remaining < STANDARD + running * ARTICLE_CALL_LIMIT) return this.counter ? left : Math.min(left, MINUTE);
    // Pace against the usual three passes plus one repair allowance and
    // one comparison per story. The larger worst-case reservation applies
    // to simultaneous jobs, not a license to spend more of the day up front.
    const page = (STANDARD + 2) * front;
    const reserve = priority === "front" ? page : priority === "section" ? 0 : Math.max(0, page - STANDARD * missing);
    const burst = Math.min(reserve, Math.floor(limit / 2));
    const paced = limit - burst;
    const available = remaining - running * ARTICLE_CALL_LIMIT - STANDARD;
    // Smooth the cost of updates over the UTC day. For first editions keep
    // room for a whole lineup change even later in the day. Never advance
    // the pace by more than a quarter of the prorated daily allowance here.
    const allowance = limit * left / DAY;
    const catchUp = priority === "front" || (priority === "lead" && !missing);
    const floor = Math.min(paced * left / DAY, catchUp ? allowance - Math.min(burst, allowance / 4) : Infinity);
    if (available >= Math.floor(floor)) return 0;
    // When the daily pace is tight, let a newly arrived front-page
    // story use spare slots in this half-hour. Count real recent use
    // (including readers), reserve the entire potential review and never
    // borrow more than a small fraction of the remaining free requests.
    if (firstPass && priority === "front" && this.counter) {
      const window = 30 * MINUTE;
      const budget = Math.floor(Math.min(remaining / 12, remaining * window / left));
      const recent = this.calls.filter((at) => at > now - window).length;
      if (recent + ARTICLE_CALL_LIMIT * (running + 1) <= budget) return 0;
    }
    const delay = Math.max(1, Math.min(catchUp ? MINUTE : 5 * MINUTE, Math.ceil(left - DAY * (available + 1) / paced) + 1));
    if (running || priority === "section" || (priority !== "front" && missing)) return delay;
    // If another app spent much of the day’s quota, a fixed UTC target
    // could otherwise starve the front page for hours. Space the remaining
    // stories using the actual calls spent. An unchanged story costs
    // one comparison, a standard story three, a revised one
    // five to seven. Never carry forward debt for more than one full job.
    const interval = left / remaining;
    let due = 0;
    for (const at of this.calls.slice(-ARTICLE_CALL_LIMIT)) due = Math.max(due, at) + interval;
    return Math.min(delay, Math.max(0, Math.ceil(due - now)));
  }

  /** Count the real outgoing request, so unchanged articles cost nothing. */
  take(): void {
    const now = this.now();
    this.roll(now);
    const wait = Math.max(this.pausedUntil - now, this.nextMinute(now, 1), this.counter?.remaining === 0 ? this.date + DAY - now : 0);
    if (wait > 0) throw new NewsError("upstream_busy", "The free models are temporarily unavailable. Please try again later.", Math.ceil(wait / 1000));
    this.log?.recordCall(now);
    this.calls.push(now);
    if (this.counter) this.counter.remaining--;
  }

  /** Honor provider cooldowns for every path sharing this credential. */
  pause(response: Response): number {
    const now = this.now();
    const hint = resetAt(response.headers, now);
    const fallback = response.status === 429 ? MINUTE : 5 * MINUTE;
    this.pausedUntil = Math.max(this.pausedUntil, (hint || now + fallback) + 1000);
    this.probeAfter = 0;
    this.log?.pauseUntil(this.pausedUntil);
    return Math.ceil((this.pausedUntil - now) / 1000);
  }
}
