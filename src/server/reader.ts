import { Worker } from "node:worker_threads";
import { queryKey, type SearchQuery } from "../shared/query.ts";
import type { Found } from "./archive.ts";
import { Cache } from "./cache.ts";
import { NewsError } from "./gdelt.ts";
import { QUARTER } from "./store.ts";
import type { Status } from "./updater.ts";

export interface Request {
  key: string;
  query: SearchQuery;
  progress: Status;
  now: number;
}
export interface Reply {
  key: string;
  found?: Found | null;
  damaged?: boolean;
  error?: string;
}

interface Pending {
  promise: Promise<Found | null>;
  finish: (value: Found | null) => void;
  fail: (error: Error) => void;
}

/** A separate SQLite connection keeps long scans away from both HTTP and
 * ingestion. Coalesce equal searches and bound outstanding work and memory. */
export class Reader {
  private worker: Worker | null = null;
  private readonly pending = new Map<string, Pending>();
  private cache = new Cache<Found>(12);
  private readonly path: string;
  private readonly damaged: () => void;

  constructor(path: string, damaged: () => void) {
    this.path = path;
    this.damaged = damaged;
  }

  find(query: SearchQuery, progress: Status, now = Date.now()): Promise<Found | null> {
    const key = JSON.stringify([queryKey(query), progress.updatedAt, progress.coveredFrom, progress.gramVersion, Math.ceil(now / QUARTER)]);
    const cached = this.cache.get(key, 30_000);
    if (cached) return Promise.resolve(cached);
    const waiting = this.pending.get(key);
    if (waiting) return waiting.promise;
    if (this.pending.size >= 32) throw new NewsError("upstream_busy", "The news archive is busy.", 5);
    const worker = this.worker ?? this.start();
    const { promise, resolve, reject } = Promise.withResolvers<Found | null>();
    this.pending.set(key, { promise, finish: resolve, fail: reject });
    worker.ref();
    worker.postMessage({ key, query, progress, now } satisfies Request);
    return promise;
  }

  private start(): Worker {
    const script = import.meta.url.endsWith(".ts") ? "./searchWorker.ts" : "./search-worker.js";
    const worker = new Worker(new URL(script, import.meta.url), { workerData: this.path });
    this.worker = worker;
    worker.on("message", ({ key, found, error, damaged }: Reply) => {
      if (worker !== this.worker) return;
      if (damaged) {
        this.close();
        this.damaged();
        return;
      }
      const reader = this.pending.get(key);
      this.pending.delete(key);
      if (!this.pending.size) worker.unref();
      if (error) reader?.fail(new Error(error));
      else {
        if (found) this.cache.set(key, found);
        reader?.finish(found ?? null);
      }
    });
    worker.on("error", (error) => console.error("Archive reader stopped.", error));
    worker.on("exit", () => {
      if (worker === this.worker) this.close();
    });
    worker.unref();
    return worker;
  }

  close(): void {
    void this.worker?.terminate();
    this.worker = null;
    this.cache = new Cache<Found>(12);
    for (const reader of this.pending.values()) reader.finish(null);
    this.pending.clear();
  }
}
