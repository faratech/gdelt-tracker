import { createHash } from "node:crypto";
import { getDomain } from "tldts";
import { briefingSources, publisherFiller } from "../../shared/briefing.ts";
import { idOf } from "../../shared/links.ts";
import type { ReportSource } from "../../shared/reports.ts";
import { headlineWords, toStory } from "../../shared/stories.ts";
import type { Article } from "../../shared/types.ts";
import type { Reading } from "./extract.ts";
import type { Read } from "./reading.ts";

export interface Evidence {
  source: ReportSource;
  text: string;
  /** Binds a revision to the source material without storing article bodies. */
  fingerprint: string;
}

const digest = (value: string): string => createHash("sha256").update(value).digest("hex");
const plain = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const clean = (s: string) => s.replace(/https?:\/\/\S+/giu, "").replace(/\bsk-or-[\w-]+/giu, "").trim();
const MAX_READ = 6;
const MAX_INPUT = 44_000;

function shingles(text: string): Set<string> {
  const words = plain(text).split(" ");
  const phrases = new Set<string>();
  for (let i = 0; i + 5 <= words.length; i++) phrases.add(words.slice(i, i + 5).join(" "));
  return phrases;
}

function copy(a: Set<string>, b: Set<string>): boolean {
  if (!a.size || !b.size) return false;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared >= Math.min(a.size, b.size) * 0.64;
}

/** The lead may change from a local name and venue to the impact and
 * country. Within an existing story only, look for one other headline
 * that connects both descriptions. Never join via a chain of matches. */
function sharesDetails(a: Set<string>, b: Set<string>): boolean {
  let shared = 0;
  for (const term of a) {
    if (term.length >= 4 && /\p{L}/u.test(term) && b.has(term) && ++shared === 2) return true;
  }
  return false;
}

/** One candidate per publisher site. Give recent reporting a chance even
 * when the longest-running outlet still supplies the lead headline. */
export function candidates(articles: Article[], limit = 12): Article[] {
  if (!articles.length) return [];
  const lead = toStory(articles).lead;
  const anchor = headlineWords(lead.title);
  let connecting: Set<string>[] | undefined;
  const seen = new Set<string>();
  const ordered: Article[] = [];
  const newest = [...articles].sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));
  for (const a of [lead, ...newest.slice(0, 3), ...briefingSources(lead, newest), ...newest]) {
    if (!URL.canParse(a.url)) continue;
    const hostname = new URL(a.url).hostname;
    const site = getDomain(hostname, { allowPrivateDomains: true }) ?? hostname;
    if (seen.has(site)) continue;
    const words = headlineWords(a.title);
    if (a !== lead && anchor.size >= 3 && words.size >= 3 && ![...words].some((w) => anchor.has(w))) {
      // Construct this only on a miss, once per group. Bound the set
      // even in a large cluster with many copies of the same story.
      connecting ??= [...new Set(newest.map((other) => other.title))]
        .slice(0, 64).map(headlineWords).filter((terms) => sharesDetails(terms, anchor));
      if (!connecting.some((terms) => sharesDetails(words, terms))) continue;
    }
    seen.add(site);
    ordered.push(a);
    if (ordered.length >= limit) break;
  }
  return ordered;
}

export function editionKey(selected: Article[]): string {
  return digest(JSON.stringify(selected.map((a) => [a.url, a.title, a.summary]).sort(([a], [b]) => a!.localeCompare(b!))));
}

/** A long report gets an opening, an ending and the most relevant middle
 * paragraphs in document order. Shorter articles contribute their full text. */
function fit(paragraphs: string[], title: string, allowance: number): string {
  const topic = headlineWords(title);
  const parts = paragraphs.map((body, i) => {
    const terms = headlineWords(body);
    let rank = i < 3 ? 8 - i : i >= paragraphs.length - 2 ? 3 : 0;
    for (const term of topic) if (terms.has(term)) rank++;
    if (/\d|\b(?:because|deadline|expected|plans? to|announced|according to|says|will|scheduled|impact|confirmed)\b/iu.test(body)) rank++;
    return { i, rank, body };
  }).sort((a, b) => b.rank - a.rank);
  const chosen = new Map<number, string>();
  for (const { i, body } of parts) {
    if (body.length + 1 > allowance) continue;
    chosen.set(i, body);
    allowance -= body.length + 1;
  }
  return [...chosen].sort(([a], [b]) => a - b).map(([, body]) => body).join("\n");
}

function reference(a: Article, access: ReportSource["access"], publishedAt: number | null): ReportSource {
  return { id: idOf(a.url), url: a.url, title: a.title, domain: a.domain, seenAt: a.seenAt, publishedAt, access };
}

/** Try multiple sites in parallel. Carry unused space forward instead of
 * truncating every publisher at the same arbitrary word count. */
export async function collectEvidence(selected: Article[], read: Read): Promise<Evidence[]> {
  const complete: { a: Article; doc: Reading; text: string; phrases: Set<string> }[] = [];
  const copies = new Set<string>();
  for (let start = 0; start < selected.length && complete.length < 4; start += 6) {
    // Look further down the list only if the first two batches didn't
    // yield two distinct articles. Respect each publisher's access policy.
    if (start >= 12 && complete.length >= 2) break;
    const batch = selected.slice(start, start + 6);
    const results = await Promise.all(batch.map((a) => read(a).catch(() => null)));
    for (const [i, a] of batch.entries()) {
      const doc = results[i];
      if (!doc) continue;
      const text = clean(doc.paragraphs.join("\n"));
      if (text.length < 450) continue;
      const phrases = shingles(text.slice(0, 25_000));
      if (complete.some((other) => copy(phrases, other.phrases))) {
        copies.add(a.url);
        continue;
      }
      complete.push({ a, doc, text, phrases });
      if (complete.length >= MAX_READ) break;
    }
  }
  if (!complete.length) return [];
  const evidence: Evidence[] = [];
  let budget = MAX_INPUT;
  const shortest = [...complete].sort((a, b) => a.text.length - b.text.length);
  for (const [i, { a, doc, text }] of shortest.entries()) {
    const allowance = Math.min(20_000, Math.floor(budget / (shortest.length - i)));
    const condensed = text.length > allowance;
    const material = condensed ? clean(fit(doc.paragraphs, a.title, allowance)) : text;
    if (material.length < 450) continue;
    budget -= material.length;
    evidence.push({
      source: reference(a, condensed ? "passages" : "article", doc.published),
      text: material, fingerprint: digest(plain(text)),
    });
  }
  if (!evidence.length) return [];
  evidence.sort((a, b) => (b.source.seenAt ?? 0) - (a.source.seenAt ?? 0));
  // With multiple full texts, don't dilute the evidence with headlines
  // or encourage citations to a teaser instead of the underlying story.
  if (evidence.length >= 2) return evidence;
  // Keep brief evidence labelled. A blocked page never becomes a full read.
  const titles = new Set(evidence.map((v) => plain(v.source.title)));
  const additional = new Set<string>();
  const teasers = new Set(complete.map(({ a }) => publisherFiller(a.summary) ? "" : plain(clean(a.summary))));
  for (const a of selected) {
    if (evidence.length === 8 || additional.size >= 3) break;
    if (copies.has(a.url) || titles.has(plain(a.title)) || evidence.some((v) => v.source.url === a.url)) continue;
    const summary = publisherFiller(a.summary) ? "" : clean(a.summary);
    const excerpt = summary.replace(/([.!?。！？])\s+[^.!?。！？]*(?:…|\.{3})$/u, "$1");
    const text = /(?:…|\.{3})$/u.test(excerpt) || excerpt.length < 25 ? "" : excerpt;
    // A wire headline often acquires a location suffix on a second
    // site. A duplicate teaser or a longer version of the same headline
    // does not give the writer an additional source of information.
    const teaser = plain(summary);
    if (teaser.length >= 60 && teasers.has(teaser)) continue;
    const title = plain(a.title);
    if (!text && [...titles].some((other) => {
      const [short, long] = title.length < other.length ? [title, other] : [other, title];
      return short.split(" ").length >= 6 && short.length >= long.length * 0.7 && long.startsWith(short + " ");
    })) continue;
    const key = plain(text || a.title);
    if (additional.has(key) || complete.some((v) => plain(v.text).includes(key))) continue;
    titles.add(title);
    teasers.add(teaser);
    additional.add(key);
    evidence.push({ source: reference(a, text ? "excerpt" : "headline", null), text, fingerprint: digest(plain(a.title) + "\n" + key) });
  }
  return evidence;
}
