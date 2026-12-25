import { grouping, headlineWords, toStory, type Story } from "../shared/stories.ts";
import { HOUR } from "../shared/time.ts";
import type { Article, TopResponse } from "../shared/types.ts";
import type { Archive } from "./archive.ts";

export const TOP_HOURS = 12;
const MAX_STORIES = 30;
/** Smaller groups are not candidates, but may belong to a larger one. */
const MAX_COMPARED = 400;
/** From 0, no words in common, to 1, the same words. */
const SAME_STORY = 0.4;
/** Work done before letting waiting requests through. */
const TURN_MS = 12;

/** What makes a story widely covered, rather than one site's listings. */
export interface Bar {
  outlets: number;
  countries: number;
}
const BAR: Bar = { outlets: 5, countries: 3 };

const pause = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Run a generator a little at a time, so that searches are not held up. */
async function inTurns<T>(steps: Generator<unknown, T>): Promise<T> {
  let started = performance.now();
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
    if (performance.now() - started > TURN_MS) {
      await pause();
      started = performance.now();
    }
  }
}

/** Chains print one text in many papers, so different headlines count for more than copies. */
function reach({ articles, countries }: Story): number {
  const headlines = new Set(articles.map((a) => a.title.toLowerCase())).size;
  return headlines * Math.sqrt(countries);
}

/** The stories with the widest coverage, widest first. */
export async function topStories(articles: Iterable<Article>, bar = BAR): Promise<Article[][]> {
  const stories = await inTurns(grouping(articles));
  await pause();
  const large = widest(stories.filter((s) => s.outlets >= Math.min(3, bar.outlets) && isNews(s.lead.title)), MAX_COMPARED);
  const merged = await inTurns(merge(large));
  const wide = merged.filter((s) => s.outlets >= bar.outlets && s.countries >= bar.countries);
  return widest(wide, MAX_STORIES).map((story) => onePerOutlet(story.articles));
}

function widest(stories: Story[], count: number): Story[] {
  return stories
    .map((story) => ({ story, reach: reach(story) }))
    .sort((a, b) => b.reach - a.reach)
    .slice(0, count)
    .map(({ story }) => story);
}

const ROUTINE = /horoscope|crossword|wordle|lottery|obituar|weather forecast/i;
const DATE_WORDS = /^(\d+\w*|january|february|march|april|june|july|august|september|october|november|december|\w+day|\w+sday|merry|happy|christma|christmas|year)$/;

/** Some headlines appear everywhere without telling of any event. */
function isNews(title: string): boolean {
  return !ROUTINE.test(title) && [...headlineWords(title)].filter((w) => !DATE_WORDS.test(w)).length >= 3;
}

/**
 * Join stories told in different words. One headline says little, but the
 * headlines of a whole group show which words the story is about.
 */
function* merge(stories: Story[]): Generator<void, Story[]> {
  const profiles: Map<string, number>[] = [];
  for (const { articles } of stories) {
    yield;
    const uses = new Map<string, number>();
    for (const { title } of articles) {
      for (const word of headlineWords(title)) uses.set(word, (uses.get(word) ?? 0) + 1 / articles.length);
    }
    profiles.push(uses);
  }
  const holders = new Map<string, number>();
  for (const profile of profiles) for (const word of profile.keys()) holders.set(word, (holders.get(word) ?? 0) + 1);
  const vectors = profiles.map((profile) => {
    const vector = new Map<string, number>();
    let sum = 0;
    for (const [word, share] of profile) {
      const weight = share * Math.log(1 + stories.length / (holders.get(word) ?? 1));
      vector.set(word, weight);
      sum += weight * weight;
    }
    for (const [word, weight] of vector) vector.set(word, weight / Math.sqrt(sum));
    return vector;
  });
  const alike = (a: Map<string, number>, b: Map<string, number>): number => {
    let sum = 0;
    for (const [word, weight] of a) sum += weight * (b.get(word) ?? 0);
    return sum;
  };

  // Largest first. Comparing only with the largest keeps chains from forming.
  const kept: { index: number; articles: Article[] }[] = [];
  for (const [i, story] of stories.entries()) {
    yield;
    const vector = vectors[i];
    const home = vector && kept.find((k) => alike(vectors[k.index] ?? new Map(), vector) >= SAME_STORY);
    if (home) home.articles.push(...story.articles);
    else kept.push({ index: i, articles: [...story.articles] });
  }
  return kept.map((k) => toStory(k.articles));
}

/** Keep the first report from each outlet. */
function onePerOutlet(articles: Article[]): Article[] {
  const first = new Map<string, Article>();
  for (const article of articles) first.set(article.domain, article);
  return [...first.values()].sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));
}

/** Keeps the top stories ready, working them out again when articles arrive. */
export class TopStories {
  private readonly archive: Archive;
  private latest: TopResponse | null = null;
  private running: Promise<void> | null = null;
  private again = false;

  constructor(archive: Archive) {
    this.archive = archive;
    archive.onArticles = () => void this.refresh();
  }

  /** Waits for the first list. Null if it could not be made. */
  async get(): Promise<TopResponse | null> {
    if (!this.latest) await this.refresh();
    return this.latest;
  }

  refresh(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.work()
      .catch((error: unknown) => console.error("Top stories could not be worked out.", error))
      .finally(() => {
        this.running = null;
        if (this.again) {
          this.again = false;
          void this.refresh();
        }
      });
    return this.running;
  }

  private async work(): Promise<void> {
    const articles: Article[] = [];
    await inTurns(collect(this.archive.recent(TOP_HOURS * HOUR, "en"), articles));
    const stories = await topStories(articles);
    this.latest = { hours: TOP_HOURS, fetchedAt: Date.now(), sample: false, stories };
  }
}

function* collect(from: Generator<Article>, into: Article[]): Generator<void, void> {
  for (const article of from) {
    into.push(article);
    yield;
  }
}
