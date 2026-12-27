import { COUNTRIES } from "./countries.ts";
import { HOUR } from "./time.ts";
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
/** Reports this far apart in time need more in common, as similar things happen again. */
const APART_MS = 36 * HOUR;
const ALIKE_APART = 0.5;

const STOP = new Set(
  ("the and for are was were with from after over says say said new his her its how why what who will has have had " +
    "not you your this that but more than out into about can all one two first today news live update updates video " +
    "watch photos photo der die das und den von mit les des une dans pour sur los las del por que con para una " +
    "january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec " +
    "monday tuesday wednesday thursday friday saturday sunday").split(" "),
);

/** Scripts written without spaces between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

const WORD = /[\p{L}\p{M}\p{N}]+/gu;

/** "chips" and "chip" are the same word here. */
const singular = (word: string): string => (word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);

/** Pages that list news. They resemble each other, but tell of nothing in particular. */
const LISTING = /^(tag|topic|category|archives?)\s*:|\blatest\b.*\bnews\b|\bnews\b.*\blatest\b|\bnews today\b/i;

/** Figures such as a magnitude, which tell apart events of one kind. */
const figures = (title: string): number[] => ownPart(title).match(/\d+[.,]\d+/g)?.map((n) => Number(n.replace(",", "."))) ?? [];
/** First reports of a figure are often corrected a little. */
const REVISED = 0.04;

/**
 * Learns which words are names, from how headlines write them. Only headlines
 * that keep capitals for names can tell, but what they show holds for the rest.
 */
class Names {
  private readonly lean = new Map<string, number>();

  learn(title: string): void {
    const later = (title.match(WORD) ?? []).slice(1).filter((w) => w.length > 2 && !/\d/.test(w));
    const capital = later.map((w) => /^\p{Lu}/u.test(w));
    if (capital.filter(Boolean).length > later.length / 2) return;
    for (const [i, word] of later.entries()) {
      const key = singular(word.toLowerCase());
      this.lean.set(key, (this.lean.get(key) ?? 0) + (capital[i] ? 1 : -1));
    }
  }

  has(word: string): boolean {
    return (this.lean.get(word) ?? 0) > 0;
  }
}

/** Outlets often add their name after a separator. */
const ownPart = (title: string): string => title.split(/\s+[|–—-]\s+|\s*[|｜]\s*/)[0] ?? "";

/** The words that tell one headline from another. */
export function headlineWords(title: string): Set<string> {
  const words = split(ownPart(title));
  return words.size >= MIN_WORDS ? words : split(title);
}

function split(text: string): Set<string> {
  const words = new Set<string>();
  for (const word of text.toLowerCase().match(WORD) ?? []) {
    if (UNSPACED.test(word)) {
      const letters = [...word];
      for (let i = 0; i < letters.length - 1; i++) words.add(`${letters[i]}${letters[i + 1]}`);
    } else if (!STOP.has(word) && (word.length > 2 || /^\d\d$/.test(word))) {
      words.add(singular(word));
    }
  }
  return words;
}

// A publisher's own country says nothing about where an event occurred.
// For local incidents, use only a place explicitly named in a headline.
const INCIDENT = /\b(?:crush|stampede|earthquake|quake|landslide|cyclone|tornado|hurricane|typhoon|eruption|explosion|crash|derailment|shooting|stabbing|building collapse|floods?|flooding|wildfire|blaze|fire|blast|shipwreck|bombing|bus accident)\b/iu;
const places = COUNTRIES.map(({ name }) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).sort((a, b) => b.length - a.length);
const location = new RegExp(String.raw`\b(?:in|across|hits?|strikes?|rocks?|shakes?) (?:the )?(?:(?:(?:north|south)?(?:east|west)ern|northern|southern|central|coastal) )?(${places.join("|")})\b`, "iu");

export function incidentCountry(title: string): string | undefined {
  return INCIDENT.test(title) ? location.exec(title)?.[1]?.toLowerCase() : undefined;
}

interface Headline {
  place?: string;
  words: Set<string>;
  /** Those of the words that are names of people, places and so on. */
  names: Set<string>;
  figures: number[];
  weight: number;
}

const holidays = new Set("boxing christmas memorial labor labour independence thanksgiving veterans valentine year".split(" ").map(singular));

/** Two words naming a holiday supply one date, not a second clue about
 * the event. Leave the weights of all other matches unchanged. */
export function holidayOnly(shared: string[]): boolean {
  return shared.length === 2 && shared.some((w) => w === "day" || w === "eve") && shared.some((w) => holidays.has(w));
}

/**
 * Whether two headlines can be of one event. Having a town or a stock phrase in
 * common is not enough: the same names must come with the same happening.
 */
function compatible(a: Headline, b: Headline, shared: string[], apart: boolean): boolean {
  if (a.place && b.place && a.place !== b.place) return false;
  const covered = shared.length / Math.min(a.words.size, b.words.size);
  if (shared.length < 2 || (shared.length < 3 && covered < 0.6) || holidayOnly(shared)) return false;
  const sharedNames = shared.filter((w) => a.names.has(w)).length;
  if (sharedNames === 0 && a.names.size > 0 && b.names.size > 0) return false;
  if (sharedNames === shared.length && covered < 0.6) return false;
  return a.figures.length === 0 || b.figures.length === 0 || a.figures.some((n) => b.figures.some((m) => Math.abs(n - m) <= (apart ? 0 : m * REVISED)));
}

interface Group extends Headline {
  from: number;
  to: number;
  articles: Article[];
}

/**
 * Group articles by headline. It yields between articles so that a caller with
 * tens of thousands can pause; use groupStories for all at once.
 */
export function* grouping(articles: Iterable<Article>, translations?: ReadonlyMap<string, string>): Generator<void, Story[]> {
  const items: { article: Article; words: Set<string> }[] = [];
  const uses = new Map<string, number>();
  const names = new Names();
  for (const article of articles) {
    const text = translations?.get(article.url) ?? article.title;
    const words = headlineWords(text);
    names.learn(text);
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
    const title = (translations?.get(article.url) ?? article.title).toLowerCase();
    let group = byTitle.get(title);
    let weight = 0;
    for (const word of words) weight += weigh(word);
    const headline: Headline = { words, weight, place: incidentCountry(title), names: new Set([...words].filter((w) => names.has(w))), figures: figures(title) };
    const listing = LISTING.test(title);
    const at = time(article);
    if (!group && !listing && words.size >= MIN_WORDS) {
      const candidates = new Set<Group>();
      for (const word of words) {
        for (const candidate of byWord.get(word)?.slice(-LOOK_BACK) ?? []) candidates.add(candidate);
      }
      let best = 0;
      for (const candidate of candidates) {
        const both: string[] = [];
        let shared = 0;
        for (const word of words) {
          if (!candidate.words.has(word)) continue;
          both.push(word);
          shared += weigh(word);
        }
        const alike = shared / (weight + candidate.weight - shared);
        const apart = Math.max(candidate.from - at, at - candidate.to) > APART_MS;
        if (alike >= Math.max(best, apart ? ALIKE_APART : ALIKE) && compatible(headline, candidate, both, apart)) {
          best = alike;
          group = candidate;
        }
      }
    }
    if (group) {
      group.articles.push(article);
      group.place ??= headline.place;
      group.from = Math.min(group.from, at);
      group.to = Math.max(group.to, at);
    } else {
      group = { ...headline, from: at, to: at, articles: [article] };
      groups.push(group);
      for (const word of listing ? [] : words) {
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

export function groupStories(articles: Iterable<Article>, translations?: ReadonlyMap<string, string>): Story[] {
  const steps = grouping(articles, translations);
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}

const time = (article: Article): number => article.seenAt ?? 0;

/** Use the first report per outlet, matching the public list. Each doubling
 * of repeated coverage adds just half the weight of a different headline. */
export function reach(articles: Article[], countries: number): number {
  const outlets = new Set<string>();
  const titles = new Set<string>();
  for (let i = articles.length - 1; i >= 0; i--) {
    const article = articles[i]!;
    if (outlets.has(article.domain)) continue;
    outlets.add(article.domain);
    titles.add(article.title.toLowerCase());
  }
  const repeats = outlets.size - titles.size;
  return (titles.size + 0.5 * Math.log2(1 + repeats)) * Math.sqrt(countries);
}

/** @param prefers Outlets to take the headline from, where they have the story. */
export function toStory(reports: Article[], prefers?: (article: Article) => boolean): Story {
  const articles = reports.slice().sort((a, b) => time(b) - time(a));
  const titles = new Map<string, number>();
  for (const { title } of articles) titles.set(title, (titles.get(title) ?? 0) + 1);
  // The headline most outlets use, then one with a picture, then the newest.
  const score = (a: Article): number => (titles.get(a.title) ?? 0) * 2 + (a.image ? 1 : 0);
  const liked = prefers ? articles.filter(prefers) : [];
  const lead = (liked.length > 0 ? liked : articles).reduce((best, a) => (score(a) > score(best) ? a : best));
  return {
    key: (articles.at(-1) ?? lead).url,
    lead,
    articles,
    outlets: new Set(articles.map((a) => a.domain)).size,
    countries: new Set(articles.map((a) => a.country).filter(Boolean)).size,
  };
}
