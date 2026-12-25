// Feeds for news readers: big stories as they come up, and a summary of each day.
import { dayName, endOf } from "./days.ts";
import type { DayStory } from "./dayPage.ts";
import { escaped, type Site } from "./site.ts";

export interface Entry extends DayStory {
  id: string;
  /** When the story became big. */
  notedAt: number;
}

// Headlines can hold characters that no XML file may.
const text = (value: string): string => escaped(value.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, ""));
const item = (id: string, title: string, link: string, at: number, description: string): string =>
  `<item><title>${text(title)}</title><link>${text(link)}</link><guid isPermaLink="false">${text(id)}</guid><pubDate>${new Date(at).toUTCString()}</pubDate><description>${text(description)}</description></item>`;

function feed(title: string, about: string, path: string, origin: string, items: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>${text(title)}</title><link>${text(origin)}/</link><description>${text(about)}</description><language>en</language><atom:link href="${text(origin + path)}" rel="self" type="application/rss+xml"/>
${items.join("\n")}
</channel></rss>
`;
}

export function storyFeed(entries: Entry[], site: Site, origin: string): string {
  const items = entries.map((e) => item(e.id, e.title, origin + e.path, e.notedAt, `${e.summary && `<p>${escaped(e.summary)}</p>`}<p>Reported by ${e.extent}.</p>`));
  return feed(site.name, "Stories that many outlets report, once each", "/feed.xml", origin, items);
}

/** @param days Days that are over, newest first. */
export function dailyFeed(days: { day: string; stories: DayStory[] }[], site: Site, origin: string): string {
  const items = days.map(({ day, stories }) => {
    const list = stories.map((s) => `<li><a href="${escaped(origin + s.path)}">${escaped(s.title)}</a>, ${s.extent}</li>`);
    return item(`day-${day}`, `The news of ${dayName(day)}`, `${origin}/day/${day}`, endOf(day), `<ol>${list.join("")}</ol>`);
  });
  return feed(`${site.name}: each day`, "The most widely reported stories of each day", "/daily.xml", origin, items);
}
