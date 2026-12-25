import type { Entry } from "./store.ts";

const LENGTH = 300;
/** Shorter ones are mostly the name of a site or a section. */
const MIN = 25;
const EMPTY = /all rights reserved|copyright\b|^©|^(read|get|find|see|subscribe|sign up|stay|follow|visit|click|discover|browse) .{0,60}\b(latest|breaking|newsletter|updates|more)\b|\b(latest|breaking) news\b.*\b(from|on|and|in|updates)\b/i;

const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** An outlet's own words about an article, or nothing if they say no more than its headline. */
export function tidySummary(text: string, title: string): string {
  // Some begin with a stray sign, or with the headline again.
  let summary = text.replace(/^[\s|,.;:•–—-]+/, "");
  if (summary.startsWith(title) && summary.length > title.length) summary = summary.slice(title.length).replace(/^[\s|,.;:•–—-]+/, "");
  if (summary.length < MIN || EMPTY.test(summary) || plain(title).includes(plain(summary))) return "";
  return shorten(summary, LENGTH);
}

export function shorten(text: string, length: number): string {
  if (text.length <= length) return text;
  const cut = text.slice(0, length - 1);
  // Whole words only, where the script has spaces between them.
  const end = cut.lastIndexOf(" ");
  return `${(end > length / 2 ? cut.slice(0, end) : cut).replace(/[\s,.;:…–—-]+$/, "")}…`;
}

/** Drop what a site puts under every article, which is about the site. */
export function withoutRepeats(entries: Entry[]): Entry[] {
  const titles = new Map<string, Set<string>>();
  const key = (e: Entry): string => `${e.domain} ${e.summary}`;
  for (const entry of entries) {
    if (!entry.summary) continue;
    const known = titles.get(key(entry));
    if (known) known.add(entry.title);
    else titles.set(key(entry), new Set([entry.title]));
  }
  return entries.map((e) => ((titles.get(key(e))?.size ?? 0) > 1 ? { ...e, summary: "" } : e));
}
