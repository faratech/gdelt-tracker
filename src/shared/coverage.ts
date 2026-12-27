import { HOUR } from "./time.ts";
import type { Article } from "./types.ts";

export interface Interval {
  from: number;
  to: number;
}

export interface Breakdown {
  name: string;
  reports: number;
  outlets: number;
  languages: number;
  first: number | null;
  last: number | null;
}

export interface Coverage {
  period: Interval;
  reports: number;
  outlets: number;
  countries: number;
  languages: number;
  distinctHeadlines: number;
  unplaced: number;
  undated: number;
  timeline: (Interval & { reports: number; outlets: number })[];
  byCountry: Breakdown[];
  byPublisher: Breakdown[];
  byLanguage: Breakdown[];
  entities: { name: string; reports: number; outlets: number }[];
}

function breakdown(articles: Article[], field: "country" | "domain" | "language"): Breakdown[] {
  const groups = new Map<string, { outlets: Set<string>; languages: Set<string>; first: number; last: number; reports: number }>();
  for (const a of articles) {
    const name = a[field];
    if (!name) continue;
    const group = groups.get(name) ?? { outlets: new Set<string>(), languages: new Set<string>(), first: Infinity, last: -Infinity, reports: 0 };
    group.reports++;
    group.outlets.add(a.domain);
    if (a.language) group.languages.add(a.language);
    if (a.seenAt !== null) {
      group.first = Math.min(group.first, a.seenAt);
      group.last = Math.max(group.last, a.seenAt);
    }
    groups.set(name, group);
  }
  return [...groups].map(([name, group]) => ({
    name, reports: group.reports, outlets: group.outlets.size, languages: group.languages.size,
    first: Number.isFinite(group.first) ? group.first : null,
    last: Number.isFinite(group.last) ? group.last : null,
  })).sort((a, b) => b.reports - a.reports || b.outlets - a.outlets || a.name.localeCompare(b.name));
}

// Candidate names, not assertions about the people or places in an event.
// Keep multiword names intact and count each mention just once per headline.
const NAME = /(?:^|[^\p{L}\p{N}])(\p{Lu}[\p{L}\p{M}\d.’'-]*(?: (?:of |de |the |and )?\p{Lu}[\p{L}\p{M}\d.’'-]*){0,3})/gu;
const GENERIC = /^(?:A|An|The|New|How|Why|What|When|After|As|With|Watch|Video|Breaking|News|Live|Update|Updates|Earthquake|Quake|Today|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December)$/i;

export function mentions(articles: Article[], translations?: ReadonlyMap<string, string>): Coverage["entities"] {
  const candidates = new Map<string, { name: string; reports: number; outlets: Set<string> }>();
  for (const a of articles) {
    const title = translations?.get(a.url) ?? a.title;
    const used = new Set<string>();
    for (const match of title.matchAll(NAME)) {
      const name = match[1]!.replace(/^(?:The|A|An|Breaking|Live|Mayor of|President of|Governor of|Prime Minister of) /, "").replace(/(?:['’]s|[.'])$/, "");
      if (name.length < 2 || name.length > 60 || GENERIC.test(name)) continue;
      if (match.index === 0 && !/\s|^\p{Lu}{2}/u.test(name)) continue;
      const key = name.toLowerCase();
      if (used.has(key)) continue;
      used.add(key);
      const item = candidates.get(key) ?? { name, reports: 0, outlets: new Set<string>() };
      item.reports++;
      item.outlets.add(a.domain);
      candidates.set(key, item);
    }
  }
  return [...candidates.values()].filter((v) => v.reports > 1)
    .sort((a, b) => b.outlets.size - a.outlets.size || b.reports - a.reports || a.name.localeCompare(b.name))
    .slice(0, 20).map(({ name, reports, outlets }) => ({ name, reports, outlets: outlets.size }));
}

/** Count each URL once. Dates are first observations. Geography describes
 * publishers. Reports without times or locations still contribute to totals. */
export function coverage(input: Article[], period: Interval, translations?: ReadonlyMap<string, string>): Coverage {
  const articles = [...new Map(input.map((a) => [a.url, a])).values()];
  const byCountry = breakdown(articles, "country");
  const byPublisher = breakdown(articles, "domain");
  const byLanguage = breakdown(articles, "language");
  return {
    period, reports: articles.length, outlets: byPublisher.length, countries: byCountry.length,
    languages: byLanguage.length, unplaced: articles.filter((a) => !a.country).length,
    undated: articles.filter((a) => a.seenAt === null).length, byCountry, byPublisher, byLanguage,
    distinctHeadlines: new Set(articles.map((a) => a.title.toLowerCase())).size,
    timeline: timeline(articles, period), entities: mentions(articles, translations),
  };
}

export function timeline(articles: Article[], period: Interval): Coverage["timeline"] {
  const parts = 24;
  const width = Math.max(1, period.to - period.from) / parts;
  const bins = Array.from({ length: parts }, (_, i) => ({
    from: Math.round(period.from + i * width), to: Math.round(period.from + (i + 1) * width),
    reports: 0, outlets: new Set<string>(),
  }));
  for (const a of articles) {
    if (a.seenAt === null) continue;
    // GDELT rounds to the quarter hour, sometimes just beyond the right edge.
    const bin = bins[Math.max(0, Math.min(parts - 1, Math.floor((a.seenAt - period.from) / width)))]!;
    bin.reports++;
    bin.outlets.add(a.domain);
  }
  return bins.map((b) => ({ ...b, outlets: b.outlets.size }));
}

/** Compare new publishers in two adjacent hours. A wire headline copied
 * everywhere is not enough, and a lone busy site cannot cause an alert. */
export function pace(articles: Article[], end: number) {
  const first = new Map<string, Article>();
  for (const a of articles) {
    if (a.seenAt === null || a.seenAt > end) continue;
    if ((first.get(a.domain)?.seenAt ?? Infinity) > a.seenAt) first.set(a.domain, a);
  }
  const activity = (a: Article) => Math.min(a.seenAt!, a.publishedAt ?? Infinity);
  const recent = [...first.values()].filter((a) => activity(a) > end - HOUR);
  const previous = [...first.values()].filter((a) => activity(a) > end - 2 * HOUR && activity(a) <= end - HOUR).length;
  const countries = new Set(recent.map((a) => a.country).filter(Boolean)).size;
  const headlines = new Set(recent.map((a) => a.title.toLowerCase())).size;
  const breaking = recent.length >= Math.max(3, previous * 2) && countries >= 2 && headlines >= 2;
  return { recent: recent.length, previous, countries, breaking };
}
