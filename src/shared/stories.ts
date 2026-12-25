import type { Article } from "./types.ts";

/** Reports of the same event by different outlets. */
export interface Story {
  /** Stays the same while newer reports are added. */
  key: string;
  /** The report whose headline stands for the story. */
  lead: Article;
  /** Newest first. */
  articles: Article[];
  outlets: number;
  countries: number;
}

/** Headlines sharing at least this much of their weight are one story. */
const ALIKE = 0.36;
/** Shorter headlines say too little to compare. */
const MIN_WORDS = 3;
/** Words in more than this share of headlines do not help to find a match. */
const COMMON = 0.02;
/** Only this many stories sharing a word are compared, latest first. */
const LOOK_BACK = 60;

const STOP = new Set(
  ("the and for are was were with from after over says say said new his her its how why what who will has have had " +
    "not you your this that but more than out into about can all one two first today news live update updates video " +
    "watch photos photo der die das und den von mit les des une dans pour sur los las del por que con para una").split(" "),
);

/** Scripts written without spaces between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** The words that tell one headline from another. */
export function headlineWords(title: string): Set<string> {
  // Outlets often add their name after a separator.
  const own = title.split(/\s+[|–—-]\s+|\s*[|｜]\s*/)[0] ?? "";
  const words = split(own);
  return words.size >= MIN_WORDS ? words : split(title);
}

function split(text: string): Set<string> {
  const words = new Set<string>();
  for (const word of text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    if (UNSPACED.test(word)) {
      const letters = [...word];
      for (let i = 0; i < letters.length - 1; i++) words.add(`${letters[i]}${letters[i + 1]}`);
    } else if (!STOP.has(word) && (word.length > 2 || /^\d\d$/.test(word))) {
      // "chips" and "chip" are the same word here.
      words.add(word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);
    }
  }
  return words;
}

interface Group {
  words: Set<string>;
  weight: number;
  articles: Article[];
}

/**
 * Group articles by headline. It yields between articles so that a caller with
 * tens of thousands can pause; use groupStories for all at once.
 */
export function* grouping(articles: Iterable<Article>): Generator<void, Story[]> {
  const items: { article: Article; words: Set<string> }[] = [];
  const uses = new Map<string, number>();
  for (const article of articles) {
    const words = headlineWords(article.title);
    for (const word of words) uses.set(word, (uses.get(word) ?? 0) + 1);
    items.push({ article, words });
    yield;
  }

  // Rare words count for more: every headline of a search holds the searched word.
  const weigh = (word: string): number => Math.log(1 + items.length / (uses.get(word) ?? 1));
  const common = Math.max(20, items.length * COMMON);
  const groups: Group[] = [];
  const byWord = new Map<string, Group[]>();
  const byTitle = new Map<string, Group>();

  for (const { article, words } of items) {
    yield;
    const title = article.title.toLowerCase();
    let group = byTitle.get(title);
    let weight = 0;
    for (const word of words) weight += weigh(word);
    if (!group && words.size >= MIN_WORDS) {
      const candidates = new Set<Group>();
      for (const word of words) {
        for (const candidate of byWord.get(word)?.slice(-LOOK_BACK) ?? []) candidates.add(candidate);
      }
      let best = ALIKE;
      for (const candidate of candidates) {
        let shared = 0;
        for (const word of words) if (candidate.words.has(word)) shared += weigh(word);
        const alike = shared / (weight + candidate.weight - shared);
        if (alike >= best) {
          best = alike;
          group = candidate;
        }
      }
    }
    if (group) {
      group.articles.push(article);
    } else {
      group = { words, weight, articles: [article] };
      groups.push(group);
      for (const word of words) {
        const count = uses.get(word) ?? 0;
        if (count < 2 || count > common) continue;
        const sharing = byWord.get(word);
        if (sharing) sharing.push(group);
        else byWord.set(word, [group]);
      }
    }
    byTitle.set(title, group);
  }
  return groups.map((g) => toStory(g.articles));
}

export function groupStories(articles: Iterable<Article>): Story[] {
  const steps = grouping(articles);
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}

const time = (article: Article): number => article.seenAt ?? 0;

/** Chains print one text in many papers, so different headlines count for more than copies. */
export function reach(articles: Article[], countries: number): number {
  return new Set(articles.map((a) => a.title.toLowerCase())).size * Math.sqrt(countries);
}

export function toStory(reports: Article[], key?: string): Story {
  const articles = reports.toSorted((a, b) => time(b) - time(a));
  const titles = new Map<string, number>();
  for (const { title } of articles) titles.set(title, (titles.get(title) ?? 0) + 1);
  // The headline most outlets use, then one with a picture, then the newest.
  const score = (a: Article): number => (titles.get(a.title) ?? 0) * 2 + (a.image ? 1 : 0);
  const lead = articles.reduce((best, a) => (score(a) > score(best) ? a : best));
  return {
    key: key ?? (articles.at(-1) ?? lead).url,
    lead,
    articles,
    outlets: new Set(articles.map((a) => a.domain)).size,
    countries: new Set(articles.map((a) => a.country).filter(Boolean)).size,
  };
}
