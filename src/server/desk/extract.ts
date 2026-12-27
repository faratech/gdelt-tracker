import { parse, type DefaultTreeAdapterTypes as HTML } from "parse5";
import { headlineWords } from "../../shared/stories.ts";
import { publisherFiller } from "../../shared/briefing.ts";

export interface Reading {
  paragraphs: string[];
  published: number | null;
}

/** Only the visible text of a public page is eligible. Never execute scripts,
 * recover hidden articleBody data, or send a publisher's markup to readers. */
const ignored = new Set(["head", "script", "style", "iframe", "template", "noscript", "header", "footer", "nav",
  "figure", "figcaption", "aside", "form", "dialog", "button", "svg", "video", "audio", "object", "canvas"]);
const noise = /(?:^|[ _-])(?:related|recommendations?|recirculation|newsletter|share|sharing|social|outbrain|advert(?:isement|s)?|adverts?|comments?|sidebar|copyright|byline|author-bio|sponsor|breadcrumbs?|cookie|promo|read-more|more-stories|trending|most-read|follow-us|tags|caption|paywall|hidden|tools)(?:$|[ _-])/iu;
const content = /(?:article|story|entry|post|news)[-_ ]?(?:body|content|text|copy)|(?:^| )articlebody\b/iu;
const wall = /\b(?:subscribe|sign in|log in|register|create an account|join (?:now|today)) (?:now )?to (?:continue|keep reading|read (?:this|the (?:rest|full|entire))|unlock (?:this|the))|(?:subscribers?|members?) only content|this article is (?:for|exclusive to) subscribers|you(?:'ve| have) reached (?:your|the) (?:monthly|free article) limit\b/iu;
const challenge = /^(?:just a moment|access denied|enable javascript|security check|verify (?:that )?you|403 forbidden|page not found|robot check|attention required|log in|sign in|consent required)/iu;
const filler = /^(?:advertisement|sponsored|copyright|all rights reserved|read (?:also|more|next)|also read|more on this|related (?:stories|articles)|join our|you may also like|download (?:the|our)|get (?:our|the) newsletter|reporting by|editing by|this (?:article|story) (?:originally appeared|was first published)|we (?:and our partners )?use cookies)\b/iu;
// Standalone publication lines can appear inside the article container.
// Their dates and times are metadata, not evidence about the event.
const timestamp = /^(?:(?:last )?(?:updated|published|posted)(?: on)?[: ]+)?(?:(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\.?,? )?(?:\d{1,2} [a-z]{3,9}\.?|[a-z]{3,9}\.? \d{1,2}),? (?:19|20)\d\d(?:[, |·–—-]+(?:at )?\d{1,2}:\d\d(?::\d\d)?(?: ?[ap]\.?m\.?)?(?: (?:[a-z]{2,5}\b|\([a-z]{2,6}\)))?)?/iu;
function publicationLine(line: string): boolean {
  if (line.length > 500 || !/\b(?:19|20)\d\d\b/u.test(line)) return false;
  // Some publishers inline both responsive copies of a timestamp,
  // append an update stamp or run the reading time into the time zone.
  let remaining = line;
  for (let n = 0; n < 6; n++) {
    const stamp = timestamp.exec(remaining);
    if (!stamp) return false;
    remaining = remaining.slice(stamp[0].length).replace(/^[, |·–—-]+/u, "");
    if (!remaining || /^\d{1,3} min(?:ute)?s? read$/iu.test(remaining)) return true;
  }
  return false;
}
export const noText = (s: string): boolean => /(?:^|[,\s:])(?:noai|nosnippet|noarchive|noindex|none|max-snippet\s*:\s*0)(?:$|[,\s;])/iu.test(s);
const attr = (e: HTML.Element, name: string): string => e.attrs.find((a) => a.name === name)?.value ?? "";
const label = (e: HTML.Element) => [attr(e, "class"), attr(e, "id"), attr(e, "itemprop"), attr(e, "data-testid")].join(" ");
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u200b-\u200f\u202a-\u202e\ufeff]/gu, "").replace(/\s+/gu, " ").trim();

// Layout modifiers describe a wrapper containing both an article and
// a sidebar. Strip only that suffix, keeping other labels (and the
// actual sidebar nested inside the wrapper) subject to the same checks.
const layout = /(?:^|[ _-])(?:with|has|without|no)[-_](?:(?:left|right)[-_])?sidebar(?=$|[ _-])/giu;

function skip(e: HTML.Element): boolean {
  return ignored.has(e.tagName) || e.attrs.some((a) => a.name === "hidden" || a.name === "data-nosnippet" || a.name === "inert") ||
    attr(e, "aria-hidden") === "true" || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/iu.test(attr(e, "style")) || noise.test(label(e).replace(layout, " "));
}

function text(e: HTML.Element, depth = 0): string {
  if (depth > 50) return "";
  return e.childNodes.map((child) => {
    if ("value" in child) return child.value;
    if (!("tagName" in child) || skip(child)) return "";
    return child.tagName === "br" ? " " : text(child, depth + 1);
  }).join("");
}

function related(title: string, headings: string[], body: string): boolean {
  const expected = headlineWords(title);
  const terms = new Set([...expected].filter((word) => word.length > 2));
  if (terms.size < 2) return headings.some((h) => h.toLowerCase().includes(title.toLowerCase())) || body.includes(title);
  const score = (available: Set<string>) => [...terms].filter((t) => available.has(t)).length;
  if (headings.some((h) => score(headlineWords(h)) >= Math.max(2, Math.ceil(terms.size * 0.4)))) return true;
  return score(headlineWords(body.slice(0, 3200).replace(/\s+[|–—-]\s+/gu, " "))) >= Math.min(5, Math.max(2, Math.ceil(terms.size * 0.65)));
}

export function extractReading(html: string, headline: string): Reading | null {
  if (!html || !headline || html.length > 3_000_000) return null;
  const doc = parse(html);
  const headings: string[] = [];
  let published: number | null = null;
  const groups = new Map<HTML.Element | null, { priority: number; parts: string[] }>();
  let reject = false;
  let nodes = 0;
  function visit(node: HTML.Node, container: HTML.Element | null, priority: number, depth: number, excluded: boolean): void {
    if (++nodes > 60_000 || depth > 140 || reject || !("childNodes" in node)) return;
    if ("tagName" in node) {
      const tag = node.tagName;
      if (tag === "meta") {
        const key = (attr(node, "name") || attr(node, "property") || attr(node, "itemprop")).toLowerCase();
        const value = attr(node, "content");
        if (["robots", "gdelttracker", "googlebot"].includes(key) && noText(value)) reject = true;
        if (key === "isaccessibleforfree" && /^(?:false|0)$/iu.test(value)) reject = true;
        if (["og:title", "twitter:title"].includes(key)) headings.push(value);
        if (["article:published_time", "datepublished", "pubdate"].includes(key)) {
          const date = Date.parse(value);
          if (Number.isFinite(date) && date > 0 && date <= Date.now() + 60_000) published = date;
        }
        return;
      }
      if (tag === "script") {
        if (attr(node, "type").toLowerCase().includes("ld+json") &&
            /"isAccessibleForFree"\s*:\s*"?(?:false|0)\b/iu.test(text(node))) reject = true;
        return;
      }
      if (tag === "title" || tag === "h1") {
        const heading = clean(text(node));
        if (challenge.test(heading)) reject = true;
        if (heading) headings.push(heading);
        return;
      }
      excluded ||= skip(node);
      if (!excluded) {
        const level = content.test(label(node)) ? 3 : tag === "article" ? 2 : tag === "main" || attr(node, "role") === "main" ? 1 : 0;
        if (level > priority) [container, priority] = [node, level];
        if (tag === "p" || (tag === "div" && priority >= 2 && node.childNodes.every((c) => !("tagName" in c) || /^(?:em|a|strong|b|i|span|br)$/u.test(c.tagName)))) {
          const line = clean(text(node));
          if (wall.test(line)) reject = true;
          const linkedHeading = line.length < 270 && !/\p{Ll}/u.test(line) && (line.match(/\p{Lu}/gu)?.length ?? 0) >= 8 &&
            node.childNodes.some((c) => "tagName" in c && (c.tagName === "a" || c.tagName === "strong" || c.tagName === "b"));
          if (line.length >= 32 && line.length <= 8000 && !linkedHeading && !publicationLine(line) && !filler.test(line) && !publisherFiller(line)) {
            const group = groups.get(container) ?? { priority, parts: [] };
            group.parts.push(line);
            groups.set(container, group);
          }
          return;
        }
      }
    }
    for (const child of node.childNodes) {
      if ("value" in child && wall.test(child.value)) reject = true;
      visit(child, container, priority, depth + 1, excluded);
    }
  }
  visit(doc, null, 0, 0, false);
  if (nodes > 60_000 || reject) return null;
  // Choose one coherent, prose-rich container instead of joining unrelated cards.
  const ranked = [...groups.values()].map(({ priority, parts }) => {
    const paragraphs = [...new Set(parts)];
    const chars = paragraphs.join(" ").length;
    return { paragraphs, chars, rank: Math.min(chars, 20_000) * (1 + priority) };
  }).filter((g) => g.chars >= 475 && g.paragraphs.length >= 2).sort((a, b) => b.rank - a.rank);
  const best = ranked[0];
  if (!best || !related(headline, headings, best.paragraphs.join(" "))) return null;
  return { paragraphs: best.paragraphs, published };
}
