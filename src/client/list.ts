import { idOf } from "../shared/links.ts";
import { reportPath, type ReportPreview } from "../shared/reports.ts";
import { isSection, SECTIONS } from "../shared/sections.ts";
import { pace } from "../shared/coverage.ts";
import { HOUR } from "../shared/time.ts";
import { sought } from "../shared/query.ts";
import type { Article } from "../shared/types.ts";
import { bestAccount } from "../shared/accounts.ts";
import { observeArt } from "./art.ts";
import { addressOf } from "./address.ts";
import { summaryButton } from "./briefing.ts";
import { illustrationFor, subjectOf, type Illustration } from "./editorial.ts";
import { icon } from "./icons.ts";
import { h, plural } from "./dom.ts";
import { age, marked, namesOf, Pages, picture, siteName, starButton } from "./parts.ts";
import { coverageId, headline, isForeign, isSaved, sameStory, showPreviews, summaryOf, visibleStory, type Moment, type Standing, type State } from "./state.ts";

// Older cached editions lack the count. Keep the source index reachable.
const sourceLabel = (preview: ReportPreview) => preview.sourceCount ? plural(preview.sourceCount, "source") : "Sources";

export interface ListEvents {
  /** A story is pointed at, or none any more. */
  hover: (key: string | null) => void;
  keep: (standing: Standing) => void;
  prefers: (article: Article) => boolean;
}

/** How long to point at a story before the globe turns to it. */
const DWELL_MS = 180;
/** The person's own topics come after this many stories. */
const BEFORE_TOPICS = 4;
const BEFORE_HIGHLIGHTS = 7;

/** The stories, to look through and choose from. */
export class StoryList {
  private readonly root: HTMLOListElement;
  private readonly events: ListEvents;
  private readonly pages: Pages;
  private readonly topics = h("li", { className: "topics-row" });
  private readonly highlights = h("li", { className: "section-roundup" });
  private edition?: State["highlights"];
  private rows = new Map<string, { signature: string; source: Standing["story"]; element: HTMLLIElement }>();
  private subject = "";
  private latest: (() => void) | null = null;
  private restoring = false;
  private dwell: ReturnType<typeof setTimeout> | undefined;

  constructor(root: HTMLOListElement, events: ListEvents) {
    this.root = root;
    this.events = events;
    this.pages = new Pages(20, () => this.latest?.());
    const point = (event: Event): void => {
      const key = event.target instanceof Element ? (event.target.closest<HTMLElement>("[data-key]")?.dataset.key ?? null) : null;
      clearTimeout(this.dwell);
      this.dwell = setTimeout(() => events.hover(key), DWELL_MS);
    };
    let pointed: Element | null = null;
    root.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "mouse") return;
      const item = event.target instanceof Element ? event.target.closest("[data-key]") : null;
      if (item === pointed) return;
      pointed = item;
      point(event);
    });
    root.addEventListener("focusin", (event) => { if (!this.restoring) point(event); });
    for (const type of ["pointerleave", "focusout"]) {
      root.addEventListener(type, () => {
        pointed = null;
        clearTimeout(this.dwell);
        this.dwell = setTimeout(() => events.hover(null), DWELL_MS);
      });
    }
  }

  /** Restore keyboard position without selecting a story on the map. */
  restoreFocus(key: string): void {
    clearTimeout(this.dwell);
    this.restoring = true;
    this.root.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"] .story-link`)?.focus({ preventScroll: true });
    this.restoring = false;
  }

  /** Move to the next or previous story with the keyboard. */
  step(by: 1 | -1): void {
    const links = [...this.root.querySelectorAll<HTMLElement>(".story-link")];
    const at = links.findIndex((link) => link === document.activeElement);
    const next = links[at < 0 ? 0 : at + by];
    next?.focus();
    next?.closest("li")?.scrollIntoView({ block: "nearest" });
  }

  /** @param topics What to show among the stories, if anything. */
  update(state: State, moment: Moment, topics: HTMLElement | null): void {
    this.latest = () => this.update(state, moment, topics);
    const subject = `${state.view} ${state.tab} ${state.query.q} ${state.rank}`;
    if (subject !== this.subject) {
      this.subject = subject;
      this.pages.reset();
    }
    const listed = moment.listed.slice(0, this.pages.shown);
    const previews = showPreviews(state) ? state.previews : undefined;
    const words = state.view === "search" ? sought(state.query.q) : [];
    const rows: typeof this.rows = new Map();
    const recent = new Map<Illustration, number>();
    for (const [i, standing] of listed.entries()) {
      const { key } = standing.story;
      const large = i === 0 && state.view === "home" && state.tab !== "saved";
      const end = state.at ?? moment.period.to;
      const speed = standing.outlets >= 3 && end - moment.period.from >= 2 * HOUR && (!state.data?.coveredFrom || state.data.coveredFrom <= end - 2 * HOUR)
        ? pace(standing.seen, end) : null;
      const breaking = speed?.breaking ? speed.recent : 0;
      const subject = subjectOf(visibleStory(standing));
      const section = state.view === "home" && isSection(state.tab) ? SECTIONS[state.tab] : subject.label;
      const illustration = illustrationFor(subject, recent, i);
      const preview = previews && !this.events.prefers(standing.story.lead) ? previews[idOf(key)] : undefined;
      const signature = this.signature(state, standing, moment.now, large, words, breaking) + section + illustration + coverageId(state, key) + JSON.stringify(preview);
      const known = this.rows.get(key);
      if (known?.source === standing.story && known.signature === signature) rows.set(key, known);
      else {
        const element = this.row(state, standing, moment.now, large, words, breaking, section, illustration, preview);
        // A new row takes over the focus of the one it replaces.
        const focused = known?.element.contains(document.activeElement) ? document.activeElement?.className : undefined;
        known?.element.replaceWith(element);
        if (focused) [...element.querySelectorAll<HTMLElement>("a, button")].find((e) => e.className === focused)?.focus({ preventScroll: true });
        rows.set(key, { signature, source: standing.story, element });
      }
    }
    this.rows = rows;

    const wanted: HTMLElement[] = [...rows.values()].map((r) => r.element);
    if (state.view === "home" && state.tab === "top" && state.rank === "top" && state.data && state.highlights?.length &&
        !state.country && !state.window && !state.language && !state.hideRead && state.at === null) {
      this.roundup(state, state.highlights, moment.now);
      wanted.splice(BEFORE_HIGHLIGHTS, 0, this.highlights);
    }
    if (topics && wanted.length > 0) {
      if (this.topics.firstChild !== topics) this.topics.replaceChildren(topics);
      wanted.splice(BEFORE_TOPICS, 0, this.topics);
    }
    // Only what moved is touched, so that the place, the focus and a click in progress are kept.
    const keep = new Set<Element>(wanted);
    for (const child of [...this.root.children]) if (!keep.has(child)) child.remove();
    for (const [i, element] of wanted.entries()) if (this.root.children[i] !== element) this.root.insertBefore(element, this.root.children[i] ?? null);
    observeArt(this.root);
    this.pages.watch(this.root, moment.listed.length);
  }

  private roundup(state: State, highlights: NonNullable<State["highlights"]>, now: number): void {
    if (this.edition === highlights) {
      const minute = Math.floor(now / 60_000).toString();
      if (this.highlights.dataset.minute !== minute) {
        this.highlights.dataset.minute = minute;
        this.highlights.querySelectorAll("time").forEach((time, i) => time.replaceWith(age(highlights[i]!.preview?.updatedAt ?? highlights[i]!.seenAt, now)));
      }
      return;
    }
    this.edition = highlights;
    const columns = highlights.map(({ section, story, title, seenAt, outlets, preview }) => {
      const tab = h("a", { className: "section-label", href: addressOf(state, { tab: section }) },
        SECTIONS[section], h("span", { ariaHidden: "true" }, " →"));
      const href = preview ? reportPath(preview) : addressOf(state, { story, title });
      const link = h("a", { className: "roundup-headline", href, dir: "auto" }, preview?.headline ?? title);
      tab.dataset.go = "";
      if (!preview) link.dataset.go = "";
      return h("div", { className: "roundup-item" }, tab, link,
        preview?.location && h("div", { className: "event-place" }, h("span", { className: "visually-hidden" }, "Location "), preview.location),
        h("div", { className: "roundup-meta" }, age(preview?.updatedAt ?? seenAt, now), " · ",
          preview ? `AI report · ${sourceLabel(preview)}` : plural(outlets, "outlet")));
    });
    this.highlights.replaceChildren(h("h3", null, "Across the sections"), h("div", { className: "roundup-grid" }, ...columns));
  }

  private signature(state: State, standing: Standing, now: number, large: boolean, words: string[], breaking: number): string {
    const { seen, outlets, countries, gained } = standing;
    const story = visibleStory(standing);
    const { title } = headline(state, story.lead);
    const minutes = Math.floor((now - (seen[0]?.seenAt ?? 0)) / 60_000);
    const kept = sameStory(state.kept, story) !== undefined;
    return JSON.stringify([title, story.lead.url, story.lead.inText, seen.map((a) => a.url), outlets, countries, gained, minutes, large, kept, words,
      this.events.prefers(story.lead), state.country, state.english, state.summaries.size, state.aiAvailable && !isSaved(state), state.newsDesk, breaking]);
  }

  private row(state: State, standing: Standing, now: number, large: boolean, words: string[], breaking: number, section: string, illustration: Illustration | null, preview?: ReportPreview): HTMLLIElement {
    const { seen, outlets, countries, gained } = standing;
    const story = visibleStory(standing);
    const { prefers } = this.events;
    const { title, translated } = headline(state, story.lead);
    const coverage = addressOf(state, { story: coverageId(state, standing.story.key), title: story.lead.title });
    const displayTitle = preview?.headline ?? title;
    const link = h("a", { className: "story-link", href: preview ? reportPath(preview) : coverage, dir: "auto" }, ...marked(displayTitle, words));
    if (preview) {
      link.classList.add("report-link");
      link.addEventListener("click", () => state.read.mark(standing.story));
    } else link.dataset.go = "";

    const account = bestAccount(story, prefers);
    // A summary in another language says nothing under an English headline.
    const summary = account && !(translated && isForeign(account) && !state.summaries.has(account.url)) ? summaryOf(state, account) : "";
    const kicker = h("div", { className: "kicker" },
      h("span", { className: "section-label" }, section),
      preview
        ? h("span", { className: "desk-credit" }, preview.version > 1 ? "AI report · Updated" : "AI report")
        : state.newsDesk && state.view === "home" && !isSaved(state) && h("span", { className: "source-credit" }, `Source · ${siteName(story.lead.domain)}`),
      preview?.location && h("span", { className: "event-place" }, h("span", { className: "visually-hidden" }, "Location "), preview.location),
      age(preview?.updatedAt ?? seen[0]?.seenAt ?? null, now),
      state.view === "search" && story.lead.inText && h("span", { className: "text-match",
        title: "GDELT Web NGrams matched your search in this article. The headline and summary may use different wording." }, "In article text"),
      breaking > 0 && h("b", { className: "breaking", title: "Coverage grew across multiple countries and headlines" }, `Breaking · ${breaking} new outlets in 1h`),
    );
    const publishers = namesOf(seen, story.lead, prefers);
    const sources = outlets > 1 ? plural(outlets, "outlet") : publishers;
    const geography = countries > 1 ? plural(countries, "country", "countries") : story.lead.country;
    const compare = h("a", { className: "compare-link", href: coverage, title: [publishers, geography].filter(Boolean).join(" · ") },
      icon("outlets"), `Compare ${sources}`);
    compare.dataset.go = "";
    const meta = h(
      "div",
      { className: "meta" },
      preview
        ? h("a", { className: "source-link", href: reportPath(preview) + "#sources" }, sourceLabel(preview))
        : state.aiAvailable && !isSaved(state) && seen.length > 0 && summaryButton(state, standing),
      preview ? compare : h("span", { className: "byline", title: publishers }, icon("outlets"), sources, geography && ` · ${geography}`),
      !preview && translated && h("span", null, `Translated from ${story.lead.language}`),
      gained !== null && gained > 0 && h("b", { className: "gained" }, `${plural(gained, "new report")} since you read it`),
      starButton(sameStory(state.kept, story) !== undefined, () => this.events.keep(standing)),
    );
    const element = h(
      "li",
      { className: `story${large ? " is-large" : ""}${gained === 0 ? " is-read" : ""}` },
      h("div", { className: "story-text" }, kicker, h("h3", { className: displayTitle.length > 95 ? "long-title" : "" }, link),
        preview
          ? h("p", { className: "story-summary desk-summary" }, preview.lead)
          : summary !== "" && h("p", { className: "story-summary", dir: "auto" }, ...marked(summary, words)), meta),
      picture(story, large ? "large" : "small", illustration),
    );
    element.dataset.key = story.key;
    return element;
  }
}
