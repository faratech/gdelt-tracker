import { Worker } from "node:worker_threads";
import { MINUTE } from "../../shared/time.ts";
import type { Article } from "../../shared/types.ts";
import { Cache } from "../cache.ts";
import type { Reading } from "./extract.ts";

export type Read = (article: Article) => Promise<Reading | null>;

/** Parse untrusted HTML off the search server's event loop. The worker has
 * no app environment, server secret or model client. Never cache raw HTML. */
export class ArticleReader {
  private worker?: Worker;
  private serial = 0;
  private readonly waiting = new Map<number, (result: Reading | null) => void>();
  private readonly pending = new Map<string, Promise<Reading | null>>();
  private readonly stories = new Cache<Reading>(192);
  private readonly failures = new Cache<true>(640);

  async read(article: Article): Promise<Reading | null> {
    const key = JSON.stringify([article.url, article.title, article.summary]);
    const current = this.stories.get(key, 35 * MINUTE);
    if (current) return current;
    if (this.failures.get(key, 10 * MINUTE)) return null;
    const shared = this.pending.get(key);
    if (shared) return shared;
    if (this.pending.size >= 18) return null;
    const pending = this.fetch(article);
    this.pending.set(key, pending);
    try {
      const reading = await pending;
      if (reading && reading.paragraphs.join(" ").length <= 120_000) this.stories.set(key, reading);
      else if (!reading) this.failures.set(key, true);
      return reading;
    } finally {
      this.pending.delete(key);
    }
  }

  private fetch(article: Article): Promise<Reading | null> {
    if (!this.worker) {
      const worker = new Worker(new URL("./publisher-worker.js", import.meta.url), {
        env: {}, resourceLimits: { maxOldGenerationSizeMb: 224, stackSizeMb: 4 },
      });
      worker.on("error", () => this.stop(worker));
      worker.on("exit", () => this.stop(worker));
      worker.on("message", ({ id, reading }: { id: number; reading: Reading | null }) => this.waiting.get(id)?.(reading));
      this.worker = worker;
    }
    const worker = this.worker;
    const id = ++this.serial;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.stop(worker), 10_000);
      this.waiting.set(id, (reading) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve(reading);
      });
      worker.postMessage({ id, url: article.url, title: article.title });
    });
  }

  private stop(worker: Worker): void {
    if (this.worker !== worker) return;
    this.worker = undefined;
    for (const done of this.waiting.values()) done(null);
    void worker.terminate();
  }

  close(): void {
    if (this.worker) this.stop(this.worker);
    this.stories.clear();
    this.failures.clear();
  }
}
