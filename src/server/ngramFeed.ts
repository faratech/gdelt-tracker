import { HOUR, MINUTE } from "../shared/time.ts";
import { downloads, type GetFile } from "./gdeltFiles.ts";
import { GRAM_DELAY, GRAM_WINDOW, type GramIndex } from "./ngramIndex.ts";
import { buildGrams } from "./ngramTerms.ts";

const base = "https://data.gdeltproject.org/gdeltv5/weblegacy/ngrams/";
const stamp = (at: number) => new Date(at).toISOString().replace(/\D/gu, "").slice(0, 14);
const fetchFile = downloads(fetch, Date.now, 48 * 1024 ** 2);

/** A single download pair at a time. Reconsider the newest batches
 * between files so a backfill cannot delay the next edition. */
export class GramFeed {
  private readonly index: GramIndex;
  private readonly get: GetFile;
  private readonly outlets: ReadonlyMap<string, string>;
  private readonly retry = new Map<number, number>();
  constructor(index: GramIndex, get: GetFile = fetchFile, outlets: ReadonlyMap<string, string> = new Map()) {
    this.outlets = outlets;
    this.index = index;
    this.get = get;
  }

  async step(times: number[], now: number): Promise<"added" | "missing" | "idle"> {
    for (const [time, until] of this.retry) if (now >= until) this.retry.delete(time);
    const held = new Set(this.index.batches().map((row) => row.at));
    const at = times.filter((t) => t % MINUTE === 0 && t <= now - GRAM_DELAY && t >= now - GRAM_WINDOW &&
      !held.has(t) && !this.retry.has(t)).sort((a, b) => b - a)[0];
    if (at === undefined) return "idle";
    this.retry.set(at, now + (now - at >= HOUR ? HOUR : 10 * MINUTE));
    const prefix = base + stamp(at);
    const toc = await this.get(prefix + ".toc.json.gz");
    if (!toc) return "missing";
    const data = await this.get(prefix + ".ngrams.txt.gz");
    if (!data) return "missing";
    const batch = await buildGrams(at, toc, data, this.outlets);
    if (!this.index.save(batch, now)) {
      this.retry.set(at, now + HOUR);
      return "missing";
    }
    this.retry.delete(at);
    return "added";
  }
}
