import { publisherFiller } from "./briefing.ts";
import { headlineWords, type Story } from "./stories.ts";
import type { Article } from "./types.ts";

/** What one outlet says about a story, and the reports that say the same. */
export interface Account {
  article: Article;
  same: Article[];
}

/** Summaries sharing this much of their words are one text. */
const SAME = 0.6;

const overlap = (a: Set<string>, b: Set<string>): number => {
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared / Math.max(1, Math.min(a.size, b.size));
};

/** The different summaries of a story, with near copies folded together. Those most outlets use come first. */
export function accounts(articles: Article[], prefers: (a: Article) => boolean = () => false): Account[] {
  const groups: { words: Set<string>; reports: Article[] }[] = [];
  const byText = new Map<string, Article[]>();
  for (const article of articles) {
    if (!article.summary) continue;
    // Agencies' texts are cut at different lengths, but begin alike.
    const start = article.summary.toLowerCase().slice(0, 60);
    let group = byText.get(start);
    if (!group) {
      const words = headlineWords(article.summary);
      if (words.size < 3) continue;
      const known = groups.find((g) => overlap(g.words, words) >= SAME);
      group = known?.reports ?? [];
      if (!known) groups.push({ words, reports: group });
      byText.set(start, group);
    }
    group.push(article);
  }
  return groups
    .map(({ reports }) => {
      const article = reports.find(prefers) ?? reports.reduce((best, a) => (a.summary.length > best.summary.length ? a : best));
      return { article, same: reports.filter((a) => a.domain !== article.domain), liked: prefers(article) };
    })
    .sort((a, b) => Number(b.liked) - Number(a.liked) || b.same.length - a.same.length || (b.article.seenAt ?? 0) - (a.article.seenAt ?? 0))
    .map(({ article, same }) => ({ article, same }));
}

/** The summary that tells most about a story. Some are about the outlet, and have no word of the headline. */
export function bestAccount({ lead, articles }: Story, prefers: (a: Article) => boolean = () => false): Article | null {
  const subject = headlineWords(lead.title);
  let best: Article | null = null;
  let top = 0;
  for (const article of articles) {
    if (!article.summary || publisherFiller(article.summary)) continue;
    const words = headlineWords(article.summary);
    let shared = 0;
    for (const word of subject) if (words.has(word)) shared++;
    if (shared === 0) continue;
    const score =
      Math.min(article.summary.length, 220) + 40 * Math.min(shared, 4) + (article === lead ? 80 : 0) + (prefers(article) ? 1000 : 0) - (/(?:…|\.{3})$/u.test(article.summary) ? 160 : 0);
    if (score > top) [best, top] = [article, score];
  }
  return best;
}
