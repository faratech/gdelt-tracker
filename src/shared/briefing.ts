import { BRIEFING_SOURCES, type Article } from "./types.ts";

const fingerprint = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").slice(0, 85);

// Publisher boilerplate, relative update labels and captions can look like
// sentences to the model. Leave these in the source, outside the takeaways.
const promotion = /^(?:(?:live updates?[: -]+)?(?:follow (?:along|our|us)|see (?:the |our )?(?:final score|live updates)|watch (?:live|the video)|sign up|subscribe|click here|read (?:more|the full)|stay tuned|keep up with)|(?:the |your )?official (?:source|home|website) (?:for|of))\b/iu;
const stationPromo = /\bprovides (?:local )?news, weather (?:forecasts|updates|alerts)\b/iu;
const updateLabel = /\b(?:the (?:development|story) was (?:first )?reported (?:about )?\d+ (?:minute|hour)s? ago|(?:first |last )?updated \d+ (?:minute|hour)s? ago|(?:report|source) was \.)/iu;
const caption = /^(?:file photo|photo (?:by|credit)|pictured|in this (?:file )?(?:photo|image)|(?:a person|people) (?:walks?|stands?|waits?) .{5,120}\b(?:on|in)\b.{0,28}\b20\d\d\b)/iu;

export const publisherFiller = (text: string): boolean => promotion.test(text) || stationPromo.test(text) || updateLabel.test(text) || caption.test(text);

const complete = /[.?!。！？।۔]["'’”»)]?(?:\s|$)/u;

/** Start with the headline the reader chose. Prefer distinct reporting over
 * syndicated copies, from different publishers with an excerpt if possible. */
export function briefingSources(lead: Article, seen: Article[]): Article[] {
  const sites = new Set<string>();
  const texts = new Set<string>();
  const reports: Article[] = [];
  // Prefer publishers offering at least one full sentence.
  const full: Article[] = [], partial: Article[] = [], headlines: Article[] = [];
  for (const article of seen) {
    if (!article.summary || publisherFiller(article.summary)) headlines.push(article);
    else if (complete.test(article.summary)) full.push(article);
    else partial.push(article);
  }
  const candidates = [lead, ...full, ...partial, ...headlines];
  // A syndicated headline can be the only text from the lead publisher.
  // Allow one matching headline when another outlet also has the story text.
  let needsDetail = !lead.summary || publisherFiller(lead.summary);
  for (const a of candidates) {
    if (sites.has(a.domain)) continue;
    const title = fingerprint(a.title);
    const excerpt = fingerprint(a.summary);
    const detail = excerpt.length >= 24 && !publisherFiller(a.summary);
    if (texts.has(title) && !(needsDetail && detail)) continue;
    if (excerpt.length >= 36 && texts.has(excerpt)) continue;
    if (detail) needsDetail = false;
    sites.add(a.domain);
    texts.add(title);
    if (excerpt) texts.add(excerpt);
    reports.push(a);
    if (reports.length === BRIEFING_SOURCES) break;
  }
  return reports;
}
