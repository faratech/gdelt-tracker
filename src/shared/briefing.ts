import { BRIEFING_SOURCES, type Article } from "./types.ts";

const fingerprint = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").slice(0, 85);

/** Start with the headline the reader chose. Prefer distinct reporting over
 * syndicated copies, from different publishers with an excerpt if possible. */
export function briefingSources(lead: Article, seen: Article[]): Article[] {
  const sites = new Set<string>();
  const texts = new Set<string>();
  const reports: Article[] = [];
  const candidates = [lead, ...seen.filter((a) => a.summary), ...seen.filter((a) => !a.summary)];
  for (const a of candidates) {
    if (sites.has(a.domain)) continue;
    const title = fingerprint(a.title);
    const excerpt = fingerprint(a.summary);
    if (texts.has(title) || (excerpt.length >= 36 && texts.has(excerpt))) continue;
    sites.add(a.domain);
    texts.add(title);
    if (excerpt) texts.add(excerpt);
    reports.push(a);
    if (reports.length === BRIEFING_SOURCES) break;
  }
  return reports;
}
