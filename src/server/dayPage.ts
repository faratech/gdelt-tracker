// The page of one day: the stories that most of its reporting was about.
import { bestAccount } from "../shared/accounts.ts";
import { toStory } from "../shared/stories.ts";
import type { Article } from "../shared/types.ts";
import { Cache } from "./cache.ts";
import { dayName, dayOf, endOf, shortDayName } from "./days.ts";
import type { Pages } from "./pages.ts";
import { escaped, FEEDS, shown, type Removals, type Site } from "./site.ts";
import { meta, pathOf } from "./storyPage.ts";

/** A story as it was reported on one day. */
export interface DayStory {
  path: string;
  title: string;
  summary: string;
  extent: string;
}

const PER_DAY = 10;
/** Read a few more, in case some are not to be shown. */
const SPARE = 5;
const FRESH_MS = 60_000;

export const extentOf = ({ outlets, countries }: { outlets: number; countries: number }): string =>
  `${outlets} ${outlets === 1 ? "outlet" : "outlets"}${countries > 1 ? ` in ${countries} countries` : ""}`;

/** Works out the stories of a day, and remembers them for a minute, as each has to be unpacked. */
export class Days {
  private readonly pages: Pages;
  private readonly site: Site;
  private readonly removals: Removals;
  private readonly known = new Cache<DayStory[]>(40);

  constructor(pages: Pages, site: Site, removals: Removals) {
    [this.pages, this.site, this.removals] = [pages, site, removals];
  }

  /** The most widely reported stories of a day, widest first. */
  of(day: string): DayStory[] {
    // A change to the list of removals counts at once.
    const key = `${day} ${this.removals.version}`;
    const known = this.known.get(key, FRESH_MS);
    if (known) return known;
    const stories: DayStory[] = [];
    for (const page of this.pages.day(day, PER_DAY + SPARE)) {
      const articles = shown(page.articles, this.site, this.removals);
      if (articles.length > 0 && stories.length < PER_DAY) stories.push({ path: pathOf(page, this.removals), ...inBrief(articles) });
    }
    this.known.set(key, stories);
    return stories;
  }
}

export function inBrief(articles: Article[]): Omit<DayStory, "path"> {
  const story = toStory(articles);
  return { title: story.lead.title, summary: bestAccount(story)?.summary ?? "", extent: extentOf(story) };
}

/** The page of a day, or a note that there is none if it has no stories. */
export function dayPage(html: string, day: string, stories: DayStory[], kept: string[], site: Site, origin: string): string {
  const over = Date.now() >= endOf(day);
  const name = dayName(day);
  const address = escaped(`${origin}/day/${day}`);
  const title = `The news of ${name}`;
  const about = stories.slice(0, 3).map((s) => s.title).join(". ");
  const head = [
    ...(stories.length > 0 ? [`<link rel="canonical" href="${address}">`] : []),
    ...(site.open && stories.length > 0 ? [] : [meta("robots", "noindex")]),
    meta("og:type", "website"),
    meta("og:site_name", escaped(site.name)),
    meta("og:title", title),
    meta("og:description", escaped(about)),
    meta("og:url", address),
    FEEDS,
  ];
  // Kept days are sorted, so the nearest on each side are next to it.
  const before = kept.findLast((d) => d < day);
  const after = kept.find((d) => d > day);
  const near = [
    before ? `<a rel="prev" href="/day/${before}">${shortDayName(before)}</a>` : "<span></span>",
    after ? `<a rel="next" href="/day/${after}">${shortDayName(after)}</a>` : "",
  ];
  const list = stories.map(
    (s) =>
      `<li class="story"><div class="story-text"><h3 dir="auto"><a class="story-link" href="${escaped(s.path)}">${escaped(s.title)}</a></h3>${s.summary && `<p class="story-summary" dir="auto">${escaped(s.summary)}</p>`}<p class="meta"><span>${s.extent}</span></p></div></li>`,
  );
  const body =
    stories.length > 0
      ? `<p class="day-note">${over ? "The most widely reported stories of the day" : "The most widely reported stories so far today"}</p><ol>${list.join("")}</ol>`
      : `<p class="day-note">No stories are kept for this day. <a href="/">See the latest news</a></p>`;
  return html
    .replace(/<title>.*?<\/title>/, () => `<title>${title} | ${escaped(site.name)}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, () => meta("description", escaped(about || title)))
    .replace("<!-- head -->", () => head.join("\n  "))
    .replace("<!-- day -->", () => `<h2 id="title">${name}</h2>${body}<nav class="days" aria-label="Other days">${near.join("")}</nav>`);
}

/** Whether a day in an address is a real one that has begun. */
export const isDay = (text: string): boolean => /^\d{4}-\d\d-\d\d$/.test(text) && Number.isFinite(endOf(text)) && dayOf(endOf(text) - 1) === text && text <= dayOf(Date.now());
