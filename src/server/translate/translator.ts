import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { MINUTE } from "../../shared/time.ts";
import type { Article, Translation } from "../../shared/types.ts";
import { Cache } from "../cache.ts";
import { modelFor, type LanguageCode } from "./languages.ts";

export interface Backend {
  /** Called for one batch at a time. */
  translate(code: LanguageCode, texts: string[]): Promise<string[]>;
}

/** Small enough that translations appear steadily. */
const BATCH = 8;
/** The first articles are on screen, so do them before the rest. */
const FIRST = 24;
/** Leave a language alone for this long after it fails. */
const RETRY_MS = 5 * MINUTE;

export class Translator {
  private readonly backend: Backend;
  private readonly cache: Cache<string>;
  private readonly failed: Cache<true>;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly log: (message: string) => void;

  constructor(backend: Backend, log = (message: string) => console.error(message), now = Date.now) {
    this.backend = backend;
    this.log = log;
    this.cache = new Cache(10_000, now);
    this.failed = new Cache(100, now);
  }

  /** Translate headlines, or summaries, into English, giving them out as they are ready. */
  async *translate(articles: Article[], part: "title" | "summary", signal: AbortSignal): AsyncGenerator<Translation[]> {
    const ready: Translation[] = [];
    const waiting: { article: Article; code: LanguageCode }[] = [];
    for (const article of articles) {
      const code = modelFor(article.language, article[part]);
      if (!code || !article[part]) continue;
      const known = this.known(code, article[part]);
      if (known !== undefined) ready.push({ url: article.url, text: known });
      else waiting.push({ article, code });
    }
    if (ready.length > 0) yield ready;

    for (const turn of [waiting.slice(0, FIRST), waiting.slice(FIRST)]) {
      // By language, because changing model is slow.
      for (const [code, group] of Map.groupBy(turn, (w) => w.code)) {
        for (let i = 0; i < group.length; i += BATCH) {
          const batch = group.slice(i, i + BATCH).map((w) => w.article);
          if (signal.aborted) return;
          const texts = await this.enqueue(() => this.batch(code, batch.map((a) => a[part]), signal));
          if (!texts) break;
          const translated = batch.flatMap((a, n) => {
            const text = texts[n];
            return text ? [{ url: a.url, text }] : [];
          });
          if (translated.length && !signal.aborted) yield translated;
        }
      }
    }
  }

  private known(code: LanguageCode, title: string): string | undefined {
    return this.cache.get(`${code} ${title}`, Infinity);
  }

  private async batch(code: LanguageCode, titles: string[], signal: AbortSignal): Promise<(string | undefined)[] | null> {
    // While this waited, its reader may have left or another may have asked for the same.
    if (signal.aborted || this.failed.get(code, RETRY_MS)) return null;
    const missing = [...new Set(titles.filter((t) => this.known(code, t) === undefined))];
    try {
      const translated = missing.length > 0 ? await this.backend.translate(code, missing) : [];
      missing.forEach((title, i) => {
        const text = translated[i]?.trim();
        if (text) this.cache.set(`${code} ${title}`, text);
      });
      return titles.map((t) => this.known(code, t));
    } catch (error) {
      this.failed.set(code, true);
      this.log(`Translating from "${code}" failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.tail.then(job);
    this.tail = run.catch(() => undefined);
    return run;
  }
}

/** Runs the engine in a worker, which is stopped when idle to free its memory. */
export class WorkerBackend implements Backend {
  private worker: Worker | null = null;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  async translate(code: LanguageCode, texts: string[]): Promise<string[]> {
    const used = this.worker !== null;
    try {
      return await this.attempt(code, texts);
    } catch (error) {
      // A worker that has run for long may be out of memory. A new one is not.
      if (!used) throw error;
      return this.attempt(code, texts);
    }
  }

  private async attempt(code: LanguageCode, texts: string[]): Promise<string[]> {
    clearTimeout(this.idle);
    if (!this.worker) {
      const created = new Worker(new URL("./translate-worker.js", import.meta.url), {
        workerData: { directory: this.directory },
      });
      created.on("error", () => this.stop(created));
      created.on("exit", () => this.stop(created));
      created.unref();
      this.worker = created;
    }
    const worker = this.worker;
    const ended = new AbortController();
    try {
      const { signal } = ended;
      const message = once(worker, "message", { signal });
      const exit = once(worker, "exit", { signal }).then(() => {
        throw new Error("the worker stopped");
      });
      worker.postMessage({ code, texts });
      const [reply] = (await Promise.race([message, exit])) as [{ texts?: string[]; error?: string }];
      if (!reply.texts) throw new Error(reply.error ?? "no reply");
      return reply.texts;
    } catch (error) {
      // The engine cannot be trusted after a failure, so start afresh next time.
      this.stop(worker);
      throw error;
    } finally {
      ended.abort();
      this.idle = setTimeout(() => this.stop(worker), 10 * MINUTE);
      this.idle.unref();
    }
  }

  private stop(worker: Worker): void {
    if (this.worker === worker) this.worker = null;
    void worker.terminate();
  }
}
