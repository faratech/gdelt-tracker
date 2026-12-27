import { getDomain } from "tldts";
import { classify, type Assignment, type Section } from "../shared/sections.ts";
import { idOf } from "../shared/links.ts";
import type { Signals } from "./ngramTerms.ts";
import { headlineWords, incidentCountry } from "../shared/stories.ts";
import { HOUR } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";

// A match or a markets story ages faster than a research paper. Coverage
// retains some weight even after a quiet stretch, so a significant story
// can survive a lull between updates.
const halfLife: Record<Section, number> = {
  world: 3, politics: 3.5, business: 2.5, technology: 4,
  science: 6, health: 5, sport: 2, culture: 4.5,
};

export interface Candidate {
  articles: Article[];
  assignments: Assignment[];
  sites: number;
  countries: number;
  distinct: number;
  release: boolean;
  last: number;
  age: number;
  breadth: number;
  momentum: number;
  impact: number;
  terms: Set<string>;
  context: Set<string>;
}

// Modest weight for concrete consequences reported in different words.
// Avoid ranking on sentiment or on one outlet's emphatic wording.
const CONSEQUENCE = /\b(?:evacuat\w*|displac\w+|outages?|shutdowns?|ban(?:s|ned)?|recalls?|warning|emergency|ceasefire|outbreak|strike[sd]?|protests?|resigns?|resignation|elections?|verdict|ruling|sanctions?|layoffs?|closures?|inflation|interest rates?|public health|clinical trial|approves?|approved|passes (?:bill|law)|cancell?ed|suspends?|suspended|records? broken|champions?|title win)\b/iu;
const WIRE = /\b(?:prnewswire|businesswire|globenewswire|globe newswire|accesswire|pr newswire|newsfile corp|cnw group)\b|\/(?:press[-_]?releases?|newswires?|sponsored[-_]?content|newsfile)\//iu;

export function isPressRelease(article: Article): boolean {
  return WIRE.test(article.url) || WIRE.test(article.summary);
}

/** Reduce echoes of a wire headline, mirror sites and repeated updates by
 * the same publisher. One recent pickup cannot reset the age of an old story. */
export function assess(articles: Article[], now: number, topics?: ReadonlyMap<string, number>,
  signals?: ReadonlyMap<string, Signals>): Candidate {
  const sites = new Set<string>(), countries = new Set<string>();
  const unique: Article[] = [];
  const headlines = new Set<string>(), fresh = new Set<string>();
  const terms = new Map<string, number>();
  const context = new Map<string, number>();
  const excerpts = new Set<string>();
  const impact = new Set<string>();
  let recent = 0, previous = 0, releases = 0, last = 0, second = 0;
  const paths = new Set<string>();
  const phraseCounts = new Map<number, number>();
  let profiled = 0, phraseTotal = 0;
  for (const article of articles) {
    const site = getDomain(article.domain, { allowPrivateDomains: true }) ?? article.domain;
    if (sites.has(site)) continue;
    sites.add(site);
    unique.push(article);
    const phrases = signals?.get(idOf(article.url))?.phrases;
    if (phrases && phrases.length >= 8) {
      profiled++;
      phraseTotal += phrases.length;
      for (const id of phrases) phraseCounts.set(id, (phraseCounts.get(id) ?? 0) + 1);
    }
    if (isPressRelease(article)) releases++;
    if (URL.canParse(article.url)) {
      const path = new URL(article.url).pathname;
      if (path.length >= 28) paths.add(path);
      else paths.add(article.url);
    }
    if (article.country) countries.add(article.country);
    const excerpt = article.summary.slice(0, 240);
    if (excerpt && !excerpts.has(excerpt)) {
      excerpts.add(excerpt);
      for (const word of headlineWords(excerpt)) {
        if (word.length >= 4) context.set(word, (context.get(word) ?? 0) + 1);
      }
    }
    const words = [...headlineWords(article.title)].sort();
    const key = words.join(" ") || article.title.toLowerCase();
    if (CONSEQUENCE.test(article.title)) impact.add(key);
    if (!headlines.has(key)) {
      for (const term of words) terms.set(term, (terms.get(term) ?? 0) + 1);
      headlines.add(key);
    }
    const time = Math.min(now, article.seenAt ?? 0, article.publishedAt ?? Infinity);
    if (time >= last) {
      second = last;
      last = time;
    } else if (time > second) second = time;
    const hours = (now - time) / HOUR;
    if (hours <= 1) {
      recent++;
      fresh.add(key);
    } else if (hours <= 2) previous++;
  }
  const confirmed = second || last;
  const age = Math.max(0, Math.min(24, (now - (last * 0.3 + confirmed * 0.7)) / HOUR));
  const echoed = headlines.size === 1 && sites.size >= 3;
  // An identical long path across different newspaper domains often
  // points to the same syndication network, even with edited headlines.
  const network = sites.size >= 3 && paths.size > 0 && paths.size <= Math.min(6, sites.size / 2) && headlines.size <= 4;
  const release = releases >= 2 && releases * 2 >= sites.size && headlines.size <= Math.max(2, sites.size / 4);
  // Different headlines can still carry the same wire story. Require
  // substantial agreement across a majority of sites, not a single name.
  const shared = [...phraseCounts.values()].filter((n) => n >= 0.85 * profiled).length;
  const copies = profiled >= 3 && profiled >= sites.size * 0.6 && shared >= 8 && shared * profiled >= 0.8 * phraseTotal;
  const diversity = (network || copies) && echoed ? 0.39 : echoed || network || copies ? 0.68 : 1;
  const breadth = 2.6 * Math.log2(1 + headlines.size) + 1.2 * Math.log2(1 + countries.size)
    + 0.55 * Math.log2(1 + sites.size);
  const acceleration = Math.max(0, (recent - previous) / (recent + previous + 2));
  const momentum = 1.45 * Math.log2(1 + fresh.size) + 0.4 * Math.log2(1 + recent) +
    (fresh.size > 1 ? 1.6 * acceleration : 0);
  // In small groups, an incidental word from just one of several
  // headlines should not link otherwise unrelated events.
  const required = headlines.size >= 3 ? Math.max(2, headlines.size * 0.2) : 1;
  const salient = [...terms].filter(([, n]) => n >= required)
    .sort((a, b) => b[1] - a[1]).slice(0, 10).map(([term]) => term);
  return {
    articles: unique, assignments: classify(unique, topics, signals), sites: sites.size, countries: countries.size,
    context: new Set([...context].filter(([, count]) => count >= Math.max(2, excerpts.size / 5)).map(([word]) => word)),
    impact: impact.size >= 2 ? 1 + 0.12 * impact.size / headlines.size : 1,
    distinct: headlines.size, release, last, age, breadth: breadth * diversity, momentum: momentum * diversity, terms: new Set(salient),
  };
}

/** A death, protest or response can have the same actors as a strike.
 * Before sharing one assignment, require the same action in the leading
 * headline terms plus substantial agreement across distinct introductions.
 * Context words already require corroboration from separate publishers. */
export function sameDevelopment(a: Candidate, b: Candidate): boolean {
  if (a.release || b.release || Math.min(a.sites, b.sites) < 3 ||
      Math.min(a.context.size, b.context.size) < 7 || Math.abs(a.last - b.last) > 4 * HOUR) return false;
  let subjects = 0, action = false;
  for (const word of a.terms) {
    if (!b.terms.has(word)) continue;
    if (CONSEQUENCE.test(word)) action = true;
    else if (word.length >= 4 && /\p{L}/u.test(word)) subjects++;
  }
  if (!subjects || !action) return false;
  let shared = 0;
  for (const word of a.context) if (b.context.has(word)) shared++;
  if (shared < Math.max(7, Math.max(a.context.size, b.context.size) / 2)) return false;
  const places = new Set<string>();
  for (const article of [...a.articles, ...b.articles]) {
    const place = incidentCountry(article.title);
    if (place) places.add(place);
  }
  return places.size <= 1;
}

export function significance(story: Candidate, section: Section | null, fit = 1): number {
  const hours = section ? halfLife[section] : 3;
  const weight = 0.32 + 0.68 * Math.pow(0.5, story.age / hours);
  return (story.breadth * weight + story.momentum) * story.impact * (0.68 + 0.32 * fit);
}

/** Repeated coverage can still be useful on a quiet desk. When there
 * are alternatives, strongly overlapping headlines give way to a new
 * subject. Distinct groups keep their own attribution and history. */
function novelty(a: Candidate, b: Candidate, early: boolean): number {
  let common = 0;
  for (const term of a.terms) if (b.terms.has(term)) common++;
  if (common < 3) return 1;
  const overlap = common / Math.min(a.terms.size, b.terms.size);
  if ((common >= 5 && overlap >= 0.5) || (common >= 4 && overlap >= 0.72)) return 0.12;
  // A follow-up can put earlier headline details into the introductory
  // paragraph. Require multiple different excerpts before trusting a term.
  let echoes = 0;
  for (const term of a.terms) if (!b.terms.has(term) && b.context.has(term)) echoes++;
  for (const term of b.terms) if (!a.terms.has(term) && a.context.has(term)) echoes++;
  if ((common >= 4 && echoes >= 2) || echoes >= 4) return 0.16;
  return overlap >= (common >= 4 ? 0.45 : 0.55) ? (early ? 0.33 : 0.58) : 1;
}

/** Promote a range of leading events. Do not merge their citations or
 * manufacture coverage to fill sections with little reporting. */
export function lineup(candidates: Candidate[], section: Section | null, limit: number): Article[][] {
  const pool = candidates.flatMap((story) => {
    if (story.release) return [];
    const fit = section ? story.assignments.find((a) => a.section === section)?.fit : 1;
    return fit ? [{ story, score: significance(story, section, fit) }] : [];
  }).sort((a, b) => b.score - a.score || b.story.last - a.story.last || b.story.sites - a.story.sites);
  const selected: Candidate[] = [];
  const uses = new Map<Section, number>();
  while (selected.length < limit && pool.length) {
    const early = selected.length < 8;
    let best = 0, high = -1;
    for (let i = 0; i < pool.length; i++) {
      const { story, score } = pool[i]!;
      if (score <= high) break;
      const name = story.assignments[0]?.section;
      const repeats = name ? (uses.get(name) ?? 0) : 0;
      const variety = !section && early && repeats > 1 ? Math.pow(0.85, repeats - 1) : 1;
      let distinct = 1;
      for (const other of selected) {
        distinct = Math.min(distinct, novelty(story, other, selected.length < 12));
        if (score * variety * distinct <= high) break;
      }
      const value = score * variety * distinct;
      if (value > high) {
        best = i;
        high = value;
      }
    }
    const { story } = pool.splice(best, 1)[0]!;
    selected.push(story);
    const name = story.assignments[0]?.section;
    if (name) uses.set(name, (uses.get(name) ?? 0) + 1);
  }
  return selected.map((story) => story.articles);
}
