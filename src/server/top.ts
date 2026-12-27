import { idOf } from "../shared/links.ts";
import { grouping, headlineWords, holidayOnly, incidentCountry, reach, toStory, type Story } from "../shared/stories.ts";
import { SECTIONS, type Section } from "../shared/sections.ts";
import { HOUR } from "../shared/time.ts";
import type { Article, Highlight, NewsroomStatus, Topic, TopResponse } from "../shared/types.ts";
import type { Archive } from "./archive.ts";
import { assess, isPressRelease, lineup, sameDevelopment, type Candidate } from "./ranking.ts";
import type { Signals } from "./ngramTerms.ts";
import { addSupportingReports } from "./supporting.ts";

export const TOP_HOURS = 12;
const MAX_STORIES = 30;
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

export interface EditionLists {
  top: Article[][];
  sections: Record<Section, Article[][]>;
  candidates: number;
  supportingReports: number;
  phraseReports: number;
}

/** Every section chooses its own leads. Never truncate the subject pool
 * to the global most-covered stories before looking for specialist news. */
export async function topStories(articles: Iterable<Article>, bar = BAR, now = Date.now(),
  topics?: ReadonlyMap<string, number>, signals?: ReadonlyMap<string, Signals>): Promise<EditionLists> {
  const stories = await inTurns(grouping(currentReports(articles)));
  const minimum = Math.min(SECTION_OUTLETS, bar.outlets);
  const eligible = stories.filter((s) => s.outlets >= minimum && isNews(s.lead.title));
  const merged = await inTurns(merge(widest(eligible)));
  function* rank(): Generator<void, EditionLists> {
    const pool: Candidate[] = [];
    const comparable: Candidate[] = [];
    const additions = new Map<Candidate, Article[]>();
    const score = (group: Article[]) => assess(onePerOutlet(group), now, topics, signals);
    for (const story of merged) {
      yield;
      const candidate = score(story.articles);
      if (candidate.sites < minimum) continue;
      if (candidate.context.size >= 7 && !candidate.release) {
        // Use only unmodified profiles as anchors to prevent chaining.
        // An ambiguous match keeps its own place in the selection pool.
        const matches = comparable.filter((prior) => sameDevelopment(prior, candidate));
        if (matches.length === 1) {
          const prior = matches[0]!;
          const joined = additions.get(prior) ?? [...prior.articles];
          joined.push(...candidate.articles);
          additions.set(prior, joined);
          continue;
        }
        comparable.push(candidate);
      }
      pool.push(candidate);
    }
    for (const [i, candidate] of pool.entries()) {
      const all = additions.get(candidate);
      if (!all) continue;
      yield;
      pool[i] = score(all.sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0)));
    }
    const wide = pool.filter((s) => s.sites >= bar.outlets && s.countries >= bar.countries);
    const top = lineup(wide, null, MAX_STORIES);
    const sections = {} as Record<Section, Article[][]>;
    for (const name of Object.keys(SECTIONS) as Section[]) {
      yield;
      sections[name] = lineup(pool, name, MAX_IN_SECTION);
    }
    const coverage = signals && { signals, found: new Set<string>() };
    const supportingReports = yield* addSupportingReports(allStories({ top, sections }),
      stories.filter((s) => s.outlets < minimum),
      (a) => isNews(a.title) && !isPressRelease(a) && !/\b(?:in photos|live updates|opinion|gallery|podcast)\b/iu.test(a.title), coverage);
    return { top, sections, candidates: pool.length, supportingReports, phraseReports: coverage?.found.size ?? 0 };
  }
  return inTurns(rank());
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

function widest(stories: Story[]): Story[] {
  return stories
    .map((story) => ({ story, reach: reach(story.articles, story.countries) }))
    .sort((a, b) => b.reach - a.reach)
    .map(({ story }) => story);
}

// Exclude explicit reader offers and recaps before grouping. A promotion
// with a topical prefix can otherwise lead a genuine reporting cluster,
// count towards its reach and move into the writer's source list. The raw
// archive and user-directed searches still include the original records.
const OFFER = /(?:^|[|:!–—-]\s*)(?:subscribe (?:now|today|here)\b|subscribe\b.{0,96}(?:[$£€₹]\s*\d|\d+\s*% (?:off|discount)|\bfree trial\b)|(?:sponsored content|paid advertisement|advertorial)\s*[:|–—-])/iu;
const RECAP = /\b(?:20\d\d in review|(?:top|biggest|most[- ]read|most[- ]popular|most[- ]watched) (?:[\p{L}\d-]+ ){0,3}stories (?:of |from |in |for )?(?:20\d\d|this year|the year)|stories (?:you|readers) read most (?:in )?20\d\d)\b/iu;

const ROUTINE = /\b(?:year in review|review of the year|year[- ]end (?:roundup|review)|(?:looking |a look )back (?:on|at) 20\d\d)\b|horoscope|crossword|wordle|lottery|obituar|weather (forecast|statement|advisory|alert)|last.minute|\bhints?\b.*\banswers?\b|\banswers?\b.*\bhints?\b|spangram|net worth|how to watch|viewing options|live stream|\bpreview\b|\bodds\b|predictions?\b|\binactives\b/i;
// A replicated invitation to join a lawsuit can resemble independent reporting
// on several different companies. These notices remain searchable in the archive.
const SOLICITATION = /\b(investors?|shareholders?) (have|has) (an? |the )?opportunity to lead\b.{1,180}\b(lawsuit|class action)\b|\bsecurities lawsuit alert\b/i;
const DATE_WORDS = /^(\d+\w*|january|february|march|april|june|july|august|september|october|november|december|\w+day|\w+sday|merry|happy|christma|christmas|year)$/;

function* currentReports(articles: Iterable<Article>): Generator<Article> {
  for (const a of articles) {
    if (!OFFER.test(a.title) && !RECAP.test(a.title) && !SOLICITATION.test(a.title)) yield a;
  }
}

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
  // An inverted index gives exactly the non-zero contributions to cosine
  // similarity. Compare only with retained groups so chains cannot form.
  const kept: Article[][] = [];
  const retained: Map<string, number>[] = [];
  const locations: (string | undefined)[] = [];
  const postings = new Map<string, { index: number; weight: number }[]>();
  for (const [i, story] of stories.entries()) {
    yield;
    const vector = profiles[i]!;
    let sum = 0;
    for (const [word, share] of vector) {
      const weight = share * Math.log(1 + stories.length / (holders.get(word) ?? 1));
      vector.set(word, weight);
      sum += weight * weight;
    }
    const norm = Math.sqrt(sum) || 1;
    const scores = new Map<number, number>();
    for (const [word, weight] of vector) {
      for (const item of postings.get(word) ?? []) {
        scores.set(item.index, (scores.get(item.index) ?? 0) + item.weight * weight / norm);
      }
    }
    let place: string | undefined;
    for (const article of story.articles) {
      place = incidentCountry(article.title);
      if (place) break;
    }
    let best = -1, high = SAME_STORY;
    for (const [index, score] of scores) {
      if (place && locations[index] && locations[index] !== place) continue;
      if (score > high || (score === high && (best === -1 || index < best))) {
        if ((vector.has("day") || vector.has("eve")) && holidayOnly([...vector.keys()].filter((w) => retained[index]!.has(w)))) continue;
        best = index;
        high = score;
      }
    }
    if (best !== -1) {
      kept[best]!.push(...story.articles);
      locations[best] ??= place;
      continue;
    }
    const index = kept.length;
    kept.push([...story.articles]);
    retained.push(vector);
    locations.push(place);
    for (const [word, weight] of vector) {
      const entries = postings.get(word) ?? [];
      entries.push({ index, weight: weight / norm });
      postings.set(word, entries);
    }
  }
  return kept.map((group) => toStory(group));
}

/** Keep the first report from each outlet. */
export function onePerOutlet(articles: Article[]): Article[] {
  const first = new Map<string, Article>();
  for (const article of articles) first.set(article.domain, article);
  return [...first.values()].sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));
}

type Keep = (stories: Article[][], since: number) => Generator<void, void>;

type Lists = Pick<EditionLists, "top" | "sections">;

/** Find a distinct lead from each section beyond the main lineup. Take
 * turns by rank so a second choice can never displace another desk’s first. */
export function sectionLeads({ top, sections }: Lists): Map<Section, Article[]> {
  const used = new Set(top.map((group) => group[0]?.url));
  const leads = new Map<Section, Article[]>();
  const names = Object.keys(sections) as Section[];
  for (let i = 0; i < MAX_IN_SECTION && leads.size < names.length; i++) {
    for (const name of names) {
      if (leads.has(name)) continue;
      const group = sections[name][i];
      if (group?.[0] && !used.has(group[0].url)) {
        leads.set(name, group);
        used.add(group[0].url);
      }
    }
  }
  return leads;
}

/** Process front-page stories first, then the section highlights and
 * remaining stories in round-robin order. A crossover only runs once. */
export function allStories(stories: Lists, leads = sectionLeads(stories)): Article[][] {
  const { top, sections } = stories;
  const edition = new Map([...top, ...leads.values()].map((group) => [group[0]?.url, group]));
  const lists = Object.values(sections);
  for (let i = 0; i < MAX_IN_SECTION; i++) {
    for (const list of lists) {
      const group = list[i];
      if (group?.[0]) edition.set(group[0].url, group);
    }
  }
  return [...edition.values()];
}

/** Keeps the top stories ready, working them out again when articles arrive. */
export class TopStories {
  private readonly archive: Archive;
  private readonly allowed: (article: Article) => boolean;
  private readonly keep: Keep;
  private latest: { fetchedAt: number; stories: EditionLists; leads: Map<Section, Article[]> } | null = null;
  private stats?: NewsroomStatus;
  private byReport = new Map<string, Article[]>();
  private running: Promise<void> | null = null;
  private again = false;
  onEdition?: (stories: Article[][], topCount: number, leads: number) => void;

  get status() { return this.stats; }

  /**
   * @param allowed Leaves out articles that are not to be shown.
   * @param keep Gives the stories a page of their own. It is told how far back they go.
   */
  constructor(archive: Archive, allowed: (article: Article) => boolean = () => true, keep: Keep = function* () {}) {
    [this.archive, this.allowed, this.keep] = [archive, allowed, keep];
    archive.onArticles = () => void this.refresh();
    archive.onPoll = () => {
      if (this.latest && Date.now() - this.latest.fetchedAt >= HOUR / 4 && !this.running) void this.refresh();
    };
  }

  /** Waits for the first list. Null if it could not be made. */
  async get(section: Section | null): Promise<TopResponse | null> {
    if (!this.latest) await (this.running ?? this.refresh());
    if (!this.latest) return null;
    const { fetchedAt, stories } = this.latest;
    return { hours: TOP_HOURS, fetchedAt, sample: false, stories: section ? stories.sections[section] : stories.top };
  }

  /** Compact, publication-safe links to section leads from the same
   * edition. Opening the home page requires no extra section queries. */
  highlights(fetchedAt: number, visible: (group: Article[]) => Article[]): Highlight[] {
    const edition = this.latest;
    if (!edition || edition.fetchedAt !== fetchedAt) return [];
    const result: Highlight[] = [];
    for (const section of Object.keys(SECTIONS) as Section[]) {
      const group = edition.leads.get(section);
      if (!group) continue;
      const articles = visible(group);
      if (articles.length < SECTION_OUTLETS) continue;
      const { key, lead, outlets } = toStory(articles);
      result.push({ section, story: idOf(key), title: lead.title, domain: lead.domain, seenAt: articles[0]!.seenAt, outlets });
    }
    return result;
  }

  /** Reports as shown in the current edition, before a longer-lived story
   * page selects a different day's article from the same newspaper. */
  async reportsFor(id: string): Promise<Article[]> {
    if (!this.latest) await (this.running ?? this.refresh());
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
    const graph = this.archive.knowledge;
    const signals = this.archive.webNgrams?.signals;
    const { matched, older, phrases, phraseTopics } = await inTurns(collect(this.archive.recent(TOP_HOURS * HOUR, "English"),
      articles, this.allowed, started - TOP_HOURS * HOUR, graph?.topics, signals));
    const stories = await topStories(articles, BAR, started, graph?.topics, signals);
    // Their pages come first, so that every link on the home page leads somewhere.
    const leads = sectionLeads(stories);
    const edition = allStories(stories, leads);
    await inTurns(this.keep(edition, started - TOP_HOURS * HOUR)).catch((error: unknown) => console.error("The pages of stories could not be saved.", error));
    const byReport = new Map<string, Article[]>();
    for (const group of edition) for (const report of group) byReport.set(idOf(report.url), group);
    this.byReport = byReport;
    this.latest = { stories, leads, fetchedAt: Date.now() };
    this.stats = {
      asOf: this.latest.fetchedAt, windowHours: TOP_HOURS, articles: articles.length, olderArticles: older,
      candidates: stories.candidates, supportingReports: stories.supportingReports,
      phraseReports: stories.phraseReports, phraseMatches: phrases, phraseTopics,
      latestTopicFile: graph?.latest || null, topicMatches: matched,
      sections: Object.fromEntries(Object.entries(stories.sections).map(([name, groups]) => [name, groups.length])),
    };
    this.onEdition?.(edition, stories.top.length, leads.size);
  }
}

function* collect(from: Generator<Article>, into: Article[], allowed: (article: Article) => boolean,
  since: number, topics?: ReadonlyMap<string, number>, signals?: ReadonlyMap<string, Signals>) {
  let matched = 0, older = 0, phrases = 0, phraseTopics = 0;
  for (const article of from) {
    yield;
    if (!allowed(article)) continue;
    if (article.publishedAt && article.publishedAt < since) older++;
    else {
      into.push(article);
      const key = idOf(article.url);
      if (topics?.has(key)) matched++;
      const match = signals?.get(key);
      if (match) phrases++;
      if (match?.sections) phraseTopics++;
    }
  }
  return { matched, older, phrases, phraseTopics };
}
