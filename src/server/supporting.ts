import { getDomain } from "tldts";
import { headlineWords, incidentCountry, type Story } from "../shared/stories.ts";
import type { Article } from "../shared/types.ts";

// Search for additional reporting only after a story earned its place.
// These limits match the number of sites the article reader can try.
const MAX_SITES = 24;
const MAX_ADDITIONS = 3;
const site = (a: Article) => getDomain(a.domain, { allowPrivateDomains: true }) ?? a.domain;
const words = (s: string) => [...headlineWords(s)].filter((word) => word.length >= 4 && !/^\d+$/u.test(word));

interface Profile {
  group: Article[];
  sites: Set<string>;
  place?: string;
  titles: Set<string>;
  accounts: { terms: Set<string>; details: Set<string> }[];
  extra: Article[];
}

function profile(group: Article[], index: Map<string, Profile[]>): void {
  const p: Profile = { group, sites: new Set(), titles: new Set(), accounts: [], extra: [] };
  const counts = new Map<string, number>();
  for (const a of group) {
    const publisher = site(a);
    if (p.sites.has(publisher)) continue;
    p.sites.add(publisher);
    p.place ??= incidentCountry(a.title);
    const title = words(a.title);
    for (const term of title) p.titles.add(term);
    const terms = new Set([...title, ...words(a.summary.slice(0, 240))]);
    for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
    // A team and a player's full name can supply three shared words
    // on their own. Look for a description of what took place as well.
    const details = new Set(title.filter((w) => a.title.includes(` ${w}`)));
    p.accounts.push({ terms, details });
  }
  for (const [term, n] of counts) {
    if (n < 2) continue;
    const known = index.get(term) ?? [];
    known.push(p);
    index.set(term, known);
  }
}

function corroborated(p: Profile, a: Article, hits: string[], df: Map<string, number>): boolean {
  const named = (w: string) => a.title.includes(w[0]!.toUpperCase() + w.slice(1));
  const rare = hits.filter((w) => df.get(w)! <= 20 && (p.titles.has(w) || named(w)));
  if (rare.length < 2 || !rare.some(named)) return false;
  const place = incidentCountry(a.title);
  if (place && p.place && p.place !== place) return false;
  const anchors = rare.filter((w) => p.titles.has(w));
  // A local outlet may lead with a city or person mentioned mainly
  // in the introductions elsewhere. Require both names in its own
  // introduction as well as a third shared term in its headline.
  const excerpt = a.summary.slice(0, 240);
  const names = rare.filter((w) => w.length >= 5 && named(w) && excerpt.includes(w[0]!.toUpperCase() + w.slice(1)));
  const byName = names.length >= 2 && names.some((w) => !p.titles.has(w)) && hits.filter((w) => p.titles.has(w)).length >= 2;
  if (anchors.length < 3 && !byName) return false;
  for (const [i, first] of p.accounts.entries()) {
    for (let j = i + 1; j < p.accounts.length; j++) {
      const second = p.accounts[j]!;
      const both = (w: string) => first.terms.has(w) && second.terms.has(w);
      if (!hits.some((w) => first.details.has(w) && second.details.has(w))) continue;
      if (anchors.filter(both).length >= 3 || (byName && names.every(both) && hits.filter(both).length >= 3)) return true;
    }
  }
  return false;
}

/** Recover isolated local headlines with strong agreement from two sites.
 * Only the original groups can corroborate a match. Ambiguous matches,
 * subdomains and chains of newly attached articles are excluded. */
export function* addSupportingReports(groups: Article[][], small: Story[], eligible: (a: Article) => boolean): Generator<void, number> {
  const index = new Map<string, Profile[]>();
  for (const group of groups) {
    if (group.length >= 3 && group.length < MAX_SITES) profile(group, index);
    yield;
  }
  if (!index.size) return 0;
  const df = new Map<string, number>();
  const pool: { article: Article; keys: string[]; min: number }[] = [];
  const seen = new Set(groups.flatMap((group) => group.map((a) => a.url)));
  for (const story of small) {
    for (const article of story.articles) {
      yield;
      if (seen.has(article.url)) continue;
      seen.add(article.url);
      const title = words(article.title);
      const keys = title.filter((w) => index.has(w));
      for (const w of keys) df.set(w, (df.get(w) ?? 0) + 1);
      const min = Math.max(3, Math.ceil(title.length / 2));
      if (keys.length >= min && eligible(article)) pool.push({ article, keys, min });
    }
  }
  const changed = new Set<Profile>();
  let added = 0;
  for (const { article, keys, min } of pool) {
    yield;
    const possible = new Map<Profile, string[]>();
    for (const w of keys) {
      for (const entry of index.get(w)!) {
        const common = possible.get(entry) ?? [];
        common.push(w);
        possible.set(entry, common);
      }
    }
    const matches = [...possible].filter(([p, hits]) => hits.length >= min && corroborated(p, article, hits, df));
    if (matches.length !== 1) continue;
    const [p] = matches[0]!;
    const publisher = site(article);
    if (p.extra.length >= MAX_ADDITIONS || p.group.length + p.extra.length >= MAX_SITES || p.sites.has(publisher)) continue;
    p.sites.add(publisher);
    p.extra.push(article);
    changed.add(p);
    added++;
  }
  for (const p of changed) {
    p.group.push(...p.extra);
    p.group.sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));
  }
  return added;
}
