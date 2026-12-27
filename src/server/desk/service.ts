import { join } from "node:path";
import { idOf } from "../../shared/links.ts";
import { groupStories } from "../../shared/stories.ts";
import { BRIEFING_SOURCES, type Article } from "../../shared/types.ts";
import type { Briefings } from "../briefing.ts";
import { NewsError } from "../gdelt.ts";
import type { Pages } from "../pages.ts";
import { shown, type Removals, type Site } from "../site.ts";
import type { TopStories } from "../top.ts";
import { Editions } from "./editions.ts";
import { Editor } from "./editor.ts";
import { NewsDesk } from "./newsroom.ts";
import { ArticleReader } from "./reading.ts";
import type { Section } from "../../shared/sections.ts";
import type { PlaceIndex } from "./location.ts";
import { reporter } from "./writer.ts";

/** A search can contain unrelated events. Only use the group of the lead
 * selected by the reader, and never supply a URL from the request itself. */
export function selection(ids: string[], articles: Article[], search: boolean): Article[] {
  if (!ids.length || ids.length > BRIEFING_SOURCES || ids.length !== new Set(ids).size) {
    throw new NewsError("bad_request", `Choose between 1 and ${BRIEFING_SOURCES} different reports.`);
  }
  const known = new Map(articles.map((a) => [idOf(a.url), a]));
  const selected = ids.flatMap((id) => known.get(id) ?? []);
  if (!selected.length) throw new NewsError("not_found", "These reports are no longer available. Refresh and try again.");
  if (!search || selected.length === 1) return selected;
  return groupStories(selected).find((s) => s.articles.includes(selected[0]!))?.articles ?? [selected[0]!];
}

export function openDesk(options: {
  places?: () => PlaceIndex | undefined;
  subjects?: (sources: Article[]) => Section[];
  briefings: Briefings | null; folder: string; site: Site; removals: Removals;
  pages: Pages | null; top: TopStories | null; perHour: number | null; days: number;
}) {
  const { briefings, folder, site, removals, pages, top, perHour, days } = options;
  if (!briefings?.router || !folder || !pages || !top) throw new Error("NEWS_DESK requires the live archive and SUMMARY_MODE=openrouter.");
  const editions = new Editions(join(folder, "reports.db"));
  briefings.quota.persist(editions);
  const reader = new ArticleReader();
  const desk = new NewsDesk({
    editions, places: options.places, subjects: options.subjects, read: (a) => reader.read(a), allowed: (a) => !removals.has(a),
    write: reporter((body, signal) => briefings.writeArticle(body, signal)),
    // Fixed categories only. Never log reader queries, source URLs, model
    // responses or request bodies.
    rejected: (category) => console.warn(`News desk held an article (${category}).`),
  });
  pages.published = (id) => desk.get(id) !== null;
  const editor = new Editor({ desk, editions, quota: briefings.quota, perHour, days, idFor: (name) => pages.currentId(name) });
  top.onEdition = (stories, count, leads) => editor.accept(stories.map((group) => shown(group, site, removals)), count, leads);
  return {
    desk, editor, publishedRevision: () => editions.publishedRevision(),
    close() {
      editor.close();
      reader.close();
      editions.close();
    },
  };
}
