import { MAX_RECORDS } from "../shared/query.ts";
import { TIMESPANS, type Timespan } from "../shared/time.ts";
import { idOf } from "../shared/links.ts";
import { toStory } from "../shared/stories.ts";
import type { ReportPreview } from "../shared/reports.ts";
import type { Article, Highlight, NewsResponse, TopResponse } from "../shared/types.ts";

/** One result page can contain both archive and upstream matches. */
export const RESULT_LIMIT = 2000 + MAX_RECORDS;
export const REPORT_CHANGES = "Show updated AI reports";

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

function coverageChange(previous: Map<string, Article>, group: Article[], known = false) {
  if (!known && !group.some((a) => previous.has(a.url))) return "new";
  return group.some((a) => changed(previous.get(a.url), a)) ? "updated" : null;
}

/** Count a story as updated when a new outlet joins, even if the headline stays the same. */
export function topChanges(known: Article[], next: Article[][]): string {
  const previous = new Map(known.map((a) => [a.url, a]));
  let added = 0;
  let updated = 0;
  for (const story of next) {
    if (story.length === 0) continue;
    const change = coverageChange(previous, story);
    if (change === "new") added++;
    if (change === "updated") updated++;
  }
  const parts = [];
  if (added) parts.push(`${added} new ${added === 1 ? "story" : "stories"}`);
  if (updated) parts.push(`${updated} updated ${updated === 1 ? "story" : "stories"}`);
  if (parts.length) return `Show ${parts.join(" and ")}`;
  return next.reduce((count, story) => count + story.length, 0) < known.length ? "Update results for this period" : "";
}

export interface EditionUpdate {
  id: string;
  title: string;
  /** When the source was observed or the desk article was published. */
  at: number;
  /** An older source can first enter this edition much later. */
  addedAt?: number;
  pending: boolean;
  kind: "recent" | "new" | "more" | "revised" | "published" | "rewritten" | "lead";
  count: number;
  domain?: string;
  section?: Highlight["section"];
  report?: ReportPreview;
}

function storyId(top: TopResponse, key: string): string {
  return top.storyIds?.[key] ?? top.previews?.[key]?.id ?? key;
}

/** One row per story. Compare against the edition still on screen, so a
 * second arrival neither loses the first one nor appends duplicate rows. */
export function editionUpdates(top: TopResponse, before?: TopResponse, prefers?: (a: Article) => boolean,
  displayed?: EditionUpdate[]): EditionUpdate[] {
  const waiting = new Map(displayed?.filter((row) => row.pending).map((row) => [row.id, row]));
  const previous = new Map(before?.stories.flat().map((a) => [a.url, a]));
  const known = new Set(before?.stories.flatMap((g) => g.length ? [storyId(before, idOf(g.at(-1)!.url))] : []));
  const published = new Map(Object.values(before?.previews ?? {}).map((p) => [p.id, p]));
  for (const lead of before?.highlights ?? []) {
    known.add(lead.preview?.id ?? lead.story);
    if (lead.preview) published.set(lead.preview.id, lead.preview);
  }
  const rows = new Map<string, EditionUpdate>();
  function add(coverage: EditionUpdate, preview?: ReportPreview): void {
    const old = preview && published.get(preview.id);
    const fresh = !!before && !!preview && (!old || preview.version !== old.version || preview.updatedAt !== old.updatedAt);
    // A desk article can arrive between GDELT batches. A newer source,
    // in turn, must link to the live coverage even if a desk article exists.
    const at = preview?.updatedAt ?? top.fetchedAt;
    const preferReport = coverage.pending ? fresh && at >= coverage.at : fresh || at >= coverage.at;
    const row: EditionUpdate = preview && preferReport ? {
      id: preview.id, at, title: preview.headline, report: preview,
      kind: preview.version > 1 ? "rewritten" : "published", count: preview.sourceCount, pending: fresh,
    } : coverage;
    if (row.pending && !row.report) {
      // A subsequent batch for another story must not keep bumping this
      // one to the top. Its first appearance stays tied to its own edition.
      const last = waiting.get(row.id);
      const same = last && last.kind === row.kind && last.at === row.at && last.title === row.title &&
        last.count === row.count && last.domain === row.domain;
      row.addedAt = same ? last.addedAt : top.fetchedAt;
    }
    const existing = rows.get(row.id);
    if (!existing || (row.pending !== existing.pending ? row.pending : row.at > existing.at)) rows.set(row.id, row);
  }

  for (const group of top.stories) {
    if (!group.length) continue;
    const key = idOf(group.at(-1)!.url);
    const id = storyId(top, key);
    const change = before && coverageChange(previous, group, known.has(id));
    const extra = change === "updated" ? group.filter((a) => !previous.has(a.url)) : [];
    const revised = change === "updated" && !extra.length;
    const latest = group[0]!.seenAt;
    const recent = revised ? group.filter((a) => changed(previous.get(a.url), a)) :
      extra.length ? extra : group.filter((a) => a.seenAt === latest);
    const lead = toStory(recent, prefers).lead;
    add({
      id, title: lead.title, pending: !!change,
      kind: change === "new" ? "new" : revised ? "revised" : extra.length ? "more" : "recent",
      at: recent[0]!.seenAt ?? top.fetchedAt,
      count: change === "new" ? group.length : recent.length, domain: lead.domain,
    }, top.previews?.[key]);
  }
  for (const lead of top.highlights ?? []) {
    const id = lead.preview?.id ?? lead.story;
    if (!rows.has(id)) add({
      id, title: lead.title, pending: !!before && !known.has(id), at: lead.seenAt ?? top.fetchedAt,
      kind: "lead", count: lead.outlets, domain: lead.domain, section: lead.section,
    }, lead.preview);
  }
  // Stable ties keep the newsroom's ranking within each GDELT batch.
  return [...rows.values()].sort((a, b) => Number(b.pending) - Number(a.pending) ||
    (b.addedAt ?? b.at) - (a.addedAt ?? a.at) || b.at - a.at);
}
