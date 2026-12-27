import { MAX_RECORDS } from "../shared/query.ts";
import { TIMESPANS, type Timespan } from "../shared/time.ts";
import type { Article, NewsResponse } from "../shared/types.ts";

/** One result page can contain both archive and upstream matches. */
export const RESULT_LIMIT = 2000 + MAX_RECORDS;

const identity = (a: Article): string => `${a.domain} ${a.title.toLowerCase()}`;

/** A publisher may correct a report at the same URL. Reordering the same
 * articles or changing their search scores alone doesn't warrant a notice. */
function changed(before: Article | undefined, after: Article): boolean {
  return !before || before.title !== after.title || before.summary !== after.summary ||
    before.seenAt !== after.seenAt || before.country !== after.country ||
    before.language !== after.language || before.domain !== after.domain || before.image !== after.image;
}

/** Keep separate outlets even when they use the same headline. */
export function newArticles(known: Article[], latest: Article[]): Article[] {
  const urls = new Set(known.map((a) => a.url));
  const titles = new Set(known.map(identity));
  return latest.filter((a) => {
    const key = identity(a);
    if (urls.has(a.url) || titles.has(key)) return false;
    urls.add(a.url);
    titles.add(key);
    return true;
  });
}

export function searchChanges(known: Article[], next: Article[]): string {
  const count = newArticles(known, next).length;
  if (count) return `Show ${count} new ${count === 1 ? "article" : "articles"}`;
  if (next.length < known.length) return "Update results for this period";
  const previous = new Map(known.map((a) => [a.url, a]));
  return next.some((a) => changed(previous.get(a.url), a)) ? "Show updated articles" : "";
}

/** Quick replies can be missing full-text hits after the upstream cache expires.
 * Keep those until a complete answer replaces them or their time runs out. */
export function reconcileNews(previous: NewsResponse, latest: NewsResponse, span: Timespan, now: number): NewsResponse {
  const since = now - TIMESPANS[span].ms;
  const recent = (a: Article): boolean => a.seenAt === null || a.seenAt >= since;
  const visible = newArticles([], latest.articles.filter(recent));
  const extra = latest.pending ? newArticles(visible, previous.articles.filter(recent)) : [];
  const all = [...visible, ...extra];
  if (all.length > RESULT_LIMIT) all.sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));
  return {
    ...latest,
    capped: latest.capped || all.length > RESULT_LIMIT || (latest.pending && previous.capped),
    articles: all.slice(0, RESULT_LIMIT),
  };
}

/** Count a story as updated when a new outlet joins, even if the headline stays the same. */
export function topChanges(known: Article[], next: Article[][]): string {
  const previous = new Map(known.map((a) => [a.url, a]));
  let added = 0;
  let updated = 0;
  for (const story of next) {
    if (story.length === 0) continue;
    if (!story.some((a) => previous.has(a.url))) added++;
    else if (story.some((a) => changed(previous.get(a.url), a))) updated++;
  }
  const parts = [];
  if (added) parts.push(`${added} new ${added === 1 ? "story" : "stories"}`);
  if (updated) parts.push(`${updated} updated ${updated === 1 ? "story" : "stories"}`);
  if (parts.length) return `Show ${parts.join(" and ")}`;
  return next.reduce((count, story) => count + story.length, 0) < known.length ? "Update results for this period" : "";
}
