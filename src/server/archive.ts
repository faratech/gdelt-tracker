import { Worker } from "node:worker_threads";
import type { SearchQuery } from "../shared/query.ts";
import { GRAM_DELAY, GRAM_WINDOW, gramQuery, type GramIndex, type GramNews } from "./ngramIndex.ts";
import { MINUTE, TIMESPANS } from "../shared/time.ts";
import type { Article, NewsResponse } from "../shared/types.ts";
import type { Knowledge } from "./knowledge.ts";
import { Reader } from "./reader.ts";
import { toMatch } from "./match.ts";
import { bounds } from "../shared/search.ts";
import { scorer } from "./relevance.ts";
import { isDamaged, QUARTER, Store } from "./store.ts";
import type { Status } from "./updater.ts";

const MAX_FOUND = 2000;

export interface Found {
  articles: Article[];
  webNgrams?: NewsResponse["webNgrams"];
  /** There were more matches than are given. */
  capped: boolean;
  updatedAt: number;
  /** Articles from before this time may be missing, as they are still being loaded. */
  coveredFrom: number;
}

/**
 * The last days of GDELT's article lists, searched on this server in
 * milliseconds. A separate index of Web NGrams can supply recent
 * article text matches beyond the headlines and summaries.
 */
export class Archive {
  private store: Store;
  private readonly reader?: Reader;
  private readonly now: () => number;
  private status: Status | null = null;
  knowledge?: Knowledge;
  /** Only the search worker reads phrase postings. Editorial signals
   * on the HTTP thread contain no text or index buckets. */
  gramReader?: GramIndex;
  webNgrams?: GramNews;
  private ready!: () => void;
  /** Settles once there is enough to answer from. */
  readonly loaded = new Promise<void>((resolve) => (this.ready = resolve));
  /** Called after new articles are loaded. */
  onArticles: () => void = () => undefined;
  /** Age the edition even when an upstream batch is late. */
  onPoll: () => void = () => undefined;
  /** Called when the file turns out to be damaged. */
  onDamage: () => void = () => undefined;

  constructor(store: Store, now = Date.now, path?: string) {
    if (path) this.reader = new Reader(path, () => this.onDamage());
    [this.store, this.now] = [store, now];
  }

  /** Take news of the loading, which happens elsewhere. */
  update(status: Status): void {
    this.status = status;
    this.ready();
    if (status.added) this.onArticles();
    else this.onPoll();
  }

  get progress(): Status | null {
    return this.status;
  }

  /** Read from another store from now on. Until it reports, searches go to GDELT. */
  replace(store: Store): void {
    this.reader?.close();
    this.store.close();
    this.store = store;
    this.status = null;
    this.knowledge = undefined;
    this.webNgrams = undefined;
  }

  /** Every recent article in one language, newest first. */
  *recent(ms: number, language: string): Generator<Article> {
    for (const article of this.watch(this.store.recent(this.now() - ms, language))) yield { ...article, relevance: 0 };
  }

  async find(query: SearchQuery): Promise<Found | null> {
    if (!this.status) return null;
    const status = this.webNgrams?.batches ? { ...this.status, gramVersion: this.webNgrams.entries } : this.status;
    return this.reader ? this.reader.find(query, status, this.now()) : this.search(query);
  }

  /** Newest matches first, or null if this cannot answer the search. */
  search(query: SearchQuery): Found | null {
    const match = this.status && toMatch(query.q);
    if (!this.status || !match) return null;
    const { updatedAt, coveredFrom } = this.status;
    const urls = new Set<string>();
    const titles = new Set<string>();
    const articles: Article[] = [];
    const range = query.range && bounds(query.range);
    const since = range?.from ?? this.now() - TIMESPANS[query.timespan].ms;
    const score = scorer(query.q);
    for (const article of this.watch(this.store.search(match, since, query.country?.name ?? null, range?.to, query))) {
      const key = `${article.domain} ${article.title.toLowerCase()}`;
      if (urls.has(article.url) || titles.has(key)) continue;
      if (articles.length === MAX_FOUND) return { articles, capped: true, updatedAt, coveredFrom };
      urls.add(article.url);
      titles.add(key);
      articles.push({ ...article, relevance: score(article.title) });
    }
    if (!this.status) return null;
    const result: Found = { articles, capped: false, updatedAt, coveredFrom };
    if (this.gramReader) {
      try {
        this.supplement(query, since, range?.to, this.gramReader, result, urls, titles);
      } catch {
        // Damage to a disposable auxiliary index must never reset news.db.
        this.gramReader.close();
        this.gramReader = undefined;
      }
    }
    return result;
  }

  private supplement(query: SearchQuery, since: number, until: number | undefined, grams: GramIndex, result: Found,
    urls: Set<string>, titles: Set<string>): void {
    const keys = gramQuery(query.q);
    if (!keys) return;
    const now = this.now();
    const after = Math.max(since, now - GRAM_WINDOW);
    const start = Math.ceil(after / QUARTER) * QUARTER;
    const files = new Set(grams.batches().map((b) => b.at).filter((at) => at >= start && (until === undefined || at < until)));
    if (!files.size) return;
    const ready = this.store.articleFiles(start).filter((at) => at <= now - GRAM_DELAY && (until === undefined || at < until));
    // Avoid a second live API search when the eligible short window
    // is indexed. Older searches and gaps still get the normal fallback.
    const covered = since >= now - GRAM_WINDOW && !!ready.length && ready.every((at) => files.has(at)) &&
      Math.max(...files) >= Math.min(now, until ?? now) - QUARTER - GRAM_DELAY - 2 * MINUTE;
    result.webNgrams = { from: Math.min(...files), to: Math.max(...files), covered };
    const score = scorer(query.q);
    for (const batch of grams.lookup(keys, after, until)) {
      const pending = batch.articles.filter((a) => !urls.has(a.url));
      if (!pending.length) continue;
      const local = new Map([...this.store.byUrl(batch.at, pending.map((a) => a.url))].map((a) => [a.url, a]));
      for (const item of pending) {
        // TOC can include a URL missing from GAL or a provisional
        // metadata batch. Never let the fallback bypass source filters.
        const article = local.get(item.url) ?? { ...item, seenAt: Math.floor(batch.at / QUARTER) * QUARTER };
        if (!article.title || (query.country && article.country !== query.country.name)) continue;
        if (query.language && article.language.toLowerCase() !== query.language.toLowerCase()) continue;
        if (query.domain && article.domain.toLowerCase() !== query.domain && !article.domain.toLowerCase().endsWith("." + query.domain)) continue;
        const key = `${article.domain} ${article.title.toLowerCase()}`;
        if (urls.has(article.url) || titles.has(key)) continue;
        if (result.articles.length === MAX_FOUND) {
          result.capped = true;
          break;
        }
        urls.add(article.url);
        titles.add(key);
        result.articles.push({ ...article, inText: true, relevance: score(article.title) });
      }
      if (result.capped) break;
    }
    result.articles.sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));
  }

  /** Pass on what is read. A damaged file ends the reading and is reported, and searches go to GDELT meanwhile. */
  private *watch<T>(rows: Iterable<T>): Generator<T> {
    try {
      yield* rows;
    } catch (error) {
      if (!isDamaged(error)) throw error;
      this.status = null;
      this.onDamage();
    }
  }
}

/** What the loading thread sends: how far it is, or that the file is damaged. */
export type Message = Status | { knowledge: Knowledge } | "damaged";

/** Open the archive in this file, and keep it up to date on a thread of its own. */
export function openArchive(path: string, days: number): Archive {
  const archive = new Archive(new Store(path), Date.now, path);
  const startGrams = (): void => {
    const worker = new Worker(new URL("./ngram-worker.js", import.meta.url), {
      workerData: path, resourceLimits: { maxOldGenerationSizeMb: 384, stackSizeMb: 4 },
    });
    worker.on("message", (news: GramNews) => {
      const changed = archive.webNgrams?.entries !== news.entries;
      archive.webNgrams = news;
      if (changed && news.batches && archive.progress) archive.onArticles();
    });
    worker.on("error", () => console.warn("The Web NGrams worker stopped. The main archive remains available."));
    worker.on("exit", () => {
      archive.webNgrams = undefined;
      setTimeout(startGrams, 5 * MINUTE).unref();
    });
    worker.unref();
  };
  if (process.env.GDELT_NGRAMS !== "0") startGrams();
  const begin = (): void => {
    const worker = new Worker(new URL("./archive-worker.js", import.meta.url), { workerData: { path, days } });
    let damaged = false;
    archive.onDamage = () => {
      damaged = true;
      void worker.terminate();
    };
    worker.on("message", (message: Message) => {
      if (message === "damaged") damaged = true;
      else if ("knowledge" in message) {
        archive.knowledge = message.knowledge;
        if (archive.progress) archive.onArticles();
      } else archive.update(message);
    });
    worker.on("error", (error) => console.error("The news loader stopped.", error));
    worker.on("exit", () => {
      if (damaged) {
        // It only held copies of public files, so they are fetched again.
        console.error("The news archive was damaged, and is being loaded again.");
        archive.replace(new Store(path, true));
      }
      setTimeout(begin, damaged ? 0 : MINUTE).unref();
    });
    worker.unref();
  };
  begin();
  return archive;
}
