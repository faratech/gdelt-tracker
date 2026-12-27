import { idOf } from "../shared/links.ts";
import { grouping, headlineWords, reach, toStory, type Story } from "../shared/stories.ts";
import { SECTIONS, sectionsOf, type Section } from "../shared/sections.ts";
import { HOUR } from "../shared/time.ts";
import type { Article, Topic, TopResponse } from "../shared/types.ts";
import type { Archive } from "./archive.ts";

export const TOP_HOURS = 12;
const MAX_STORIES = 30;
/** Smaller groups are not candidates, but may belong to a larger one. */
const MAX_COMPARED = 1200;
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
/** A subject has fewer big stories than the whole of the news, and many matter in one country only. */
const SECTION_OUTLETS = 3;
const MAX_IN_SECTION = 25;

const pause = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Run a generator a little at a time, so that searches are not held up. */
export async function inTurns<T>(steps: Generator<unknown, T>): Promise<T> {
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

/** The stories with the widest coverage, widest first, and those of each section. */
export async function topStories(articles: Iterable<Article>, bar = BAR): Promise<{ top: Article[][]; sections: Record<Section, Article[][]> }> {
  const stories = await inTurns(grouping(articles));
  await pause();
  const large = widest(stories.filter((s) => s.outlets >= Math.min(SECTION_OUTLETS, bar.outlets) && isNews(s.lead.title)), MAX_COMPARED);
  const merged = widest(await inTurns(merge(large)), MAX_COMPARED);
  const wide = merged.filter((s) => s.outlets >= bar.outlets && s.countries >= bar.countries);
  const sections = Object.fromEntries(Object.keys(SECTIONS).map((name) => [name, []])) as unknown as Record<Section, Article[][]>;
  await inTurns(sort(merged, sections));
  return { top: wide.slice(0, MAX_STORIES).map((story) => onePerOutlet(story.articles)), sections };
}

/** Put each story in the sections it belongs to, keeping their order. */
function* sort(stories: Story[], into: Record<Section, Article[][]>): Generator<void, void> {
  for (const story of stories) {
    yield;
    const articles = onePerOutlet(story.articles);
    for (const name of sectionsOf(articles)) if (into[name].length < MAX_IN_SECTION) into[name].push(articles);
  }
}

const REPORTS_IN_BRIEF = 8;
const STORIES_IN_BRIEF = 3;

/** The newest stories among the articles of a search. Those with several outlets come before single reports. */
export async function newestStories(articles: Article[], byPublisher = false): Promise<Topic["stories"]> {
  const stories = await inTurns(grouping(articles));
  const newest = (s: Story): number => s.articles[0]?.seenAt ?? 0;
  return stories
    .sort((a, b) => Number(b.outlets > 1) - Number(a.outlets > 1) || newest(b) - newest(a))
    .slice(0, STORIES_IN_BRIEF)
    .map((s) => ({
      outlets: s.outlets,
      countries: s.countries,
      newest: newest(s),
      ...(byPublisher && { publishers: [...new Set(s.articles.map((a) => a.domain))] }),
      articles: [s.lead, ...onePerOutlet(s.articles).filter((a) => a !== s.lead)].slice(0, REPORTS_IN_BRIEF),
    }));
}

function widest(stories: Story[], count: number): Story[] {
  return stories
    .map((story) => ({ story, reach: reach(story.articles, story.countries) }))
    .sort((a, b) => b.reach - a.reach)
    .slice(0, count)
    .map(({ story }) => story);
}

const ROUTINE = /horoscope|crossword|wordle|lottery|obituar|weather (forecast|statement|advisory|alert)|last.minute|\bhints?\b.*\banswers?\b|\banswers?\b.*\bhints?\b|spangram|net worth|how to watch|viewing options|live stream|\bpreview\b|\bodds\b|predictions?\b|\binactives\b/i;
// A replicated invitation to join a lawsuit can resemble independent reporting
// on several different companies. These notices remain searchable in the archive.
const SOLICITATION = /\b(investors?|shareholders?) (have|has) (an? |the )?opportunity to lead\b.{1,180}\b(lawsuit|class action)\b|\bsecurities lawsuit alert\b/i;
const DATE_WORDS = /^(\d+\w*|january|february|march|april|june|july|august|september|october|november|december|\w+day|\w+sday|merry|happy|christma|christmas|year)$/;

/** Some headlines appear everywhere without telling of any event. */
function isNews(title: string): boolean {
  return !ROUTINE.test(title) && !SOLICITATION.test(title) && [...headlineWords(title)].filter((w) => !DATE_WORDS.test(w)).length >= 3;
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
export function onePerOutlet(articles: Article[]): Article[] {
  const first = new Map<string, Article>();
  for (const article of articles) first.set(article.domain, article);
  return [...first.values()].sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));
}

type Keep = (stories: Article[][], since: number) => Generator<void, void>;

/** Every story shown anywhere, once each, widest first. */
export const allStories = ({ top, sections }: Awaited<ReturnType<typeof topStories>>): Article[][] => [
  ...new Map([...top, ...Object.values(sections).flat()].map((articles) => [articles[0]?.url, articles])).values(),
];

/** Keeps the top stories ready, working them out again when articles arrive. */
export class TopStories {
  private readonly archive: Archive;
  private readonly allowed: (article: Article) => boolean;
  private readonly keep: Keep;
  private latest: { fetchedAt: number; stories: Awaited<ReturnType<typeof topStories>> } | null = null;
  private byReport = new Map<string, Article[]>();
  private running: Promise<void> | null = null;
  private again = false;
  onEdition?: (stories: Article[][], topCount: number) => void;

  /**
   * @param allowed Leaves out articles that are not to be shown.
   * @param keep Gives the stories a page of their own. It is told how far back they go.
   */
  constructor(archive: Archive, allowed: (article: Article) => boolean = () => true, keep: Keep = function* () {}) {
    [this.archive, this.allowed, this.keep] = [archive, allowed, keep];
    archive.onArticles = () => void this.refresh();
  }

  /** Waits for the first list. Null if it could not be made. */
  async get(section: Section | null): Promise<TopResponse | null> {
    if (!this.latest) await this.refresh();
    if (!this.latest) return null;
    const { fetchedAt, stories } = this.latest;
    return { hours: TOP_HOURS, fetchedAt, sample: false, stories: section ? stories.sections[section] : stories.top };
  }

  /** Reports as shown in the current edition, before a longer-lived story
   * page selects a different day's article from the same newspaper. */
  async reportsFor(id: string): Promise<Article[]> {
    if (!this.latest) await this.refresh();
    return this.byReport.get(id) ?? [];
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
    const started = Date.now();
    const articles: Article[] = [];
    await inTurns(collect(this.archive.recent(TOP_HOURS * HOUR, "English"), articles, this.allowed));
    const stories = await topStories(articles);
    // Their pages come first, so that every link on the home page leads somewhere.
    const edition = allStories(stories);
    await inTurns(this.keep(edition, started - TOP_HOURS * HOUR)).catch((error: unknown) => console.error("The pages of stories could not be saved.", error));
    const byReport = new Map<string, Article[]>();
    for (const group of edition) for (const report of group) byReport.set(idOf(report.url), group);
    this.byReport = byReport;
    this.latest = { stories, fetchedAt: Date.now() };
    this.onEdition?.(edition, stories.top.length);
  }
}

function* collect(from: Generator<Article>, into: Article[], allowed: (article: Article) => boolean): Generator<void, void> {
  for (const article of from) {
    if (allowed(article)) into.push(article);
    yield;
  }
}
