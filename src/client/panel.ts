import { ageBand } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import { formatMoment } from "./dock.ts";
import { h, plural } from "./dom.ts";
import { icon } from "./icons.ts";
import { toPlaces, type Place } from "./places.ts";
import { countBy, headline, isForeign, outlets, type Moment, type PanelTab, type Standing, type State } from "./state.ts";

export interface PanelEvents {
  close: () => void;
  tab: (tab: PanelTab) => void;
  pick: (key: string) => void;
  country: (name: string) => void;
  /** Switch one headline between English and the original. */
  swap: (article: Article) => void;
}

/** Rows drawn at a time. More are added near the end of the list. */
const PAGE = 40;
const TABS: [PanelTab, string][] = [
  ["stories", "Stories"],
  ["reports", "Reports"],
  ["headlines", "Headlines"],
  ["countries", "Countries"],
];

/** The side panel: every story, or everything about the one on show. */
export class Panel {
  private readonly root: HTMLElement;
  private readonly events: PanelEvents;
  private readonly tabs = new Map<PanelTab, HTMLButtonElement>();
  private readonly body = h("div", { className: "panel-body", tabIndex: -1 });
  private readonly more = h("div", { className: "more" });
  private readonly nearEnd: IntersectionObserver;
  private signature = "";
  private subject = "";
  private rows: HTMLElement[] = [];
  private list: HTMLElement | null = null;
  private left = 0;
  private make: ((index: number) => HTMLElement) | null = null;
  private opener: Element | null = null;
  /** Pictures are kept, or they would flicker each time the list is drawn. */
  private readonly images = new Map<string, HTMLImageElement>();

  constructor(root: HTMLElement, events: PanelEvents) {
    this.root = root;
    this.events = events;
    const head = h("div", { className: "panel-head" });
    for (const [tab, label] of TABS) {
      const button = h("button", { type: "button", className: "tab" }, label);
      button.dataset.tab = tab;
      button.addEventListener("click", () => events.tab(tab));
      this.tabs.set(tab, button);
      head.append(button);
    }
    const close = h("button", { type: "button", className: "plain", id: "close-panel", title: "Close" }, icon("close"));
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", events.close);
    head.append(close);
    root.append(head, this.body);
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented || root.hidden) return;
      // Dialogs, the search box and notes have their own use for this key.
      if (event.target instanceof Element && event.target.closest("dialog, #search, #about, [popover]")) return;
      events.close();
    });
    this.nearEnd = new IntersectionObserver(
      (seen) => {
        // Several may arrive at once on a busy page, and only the last still holds.
        if (seen.at(-1)?.isIntersecting) this.addPage();
      },
      { root: this.body, rootMargin: "800px" },
    );
  }

  update(state: State, moment: Moment): void {
    const { panel } = state;
    const opening = this.root.hidden && panel !== null;
    const closing = !this.root.hidden && panel === null;
    this.root.hidden = panel === null;
    if (closing) {
      this.signature = "";
      this.show(0, () => h("li", null), 0);
      if (this.opener instanceof HTMLElement) this.opener.focus({ preventScroll: true });
      this.opener = null;
    }
    if (!panel) return;
    for (const [tab, button] of this.tabs) button.setAttribute("aria-pressed", String(tab === panel));
    if (opening) this.opener = document.activeElement;
    this.fill(panel, state, moment);
    if (opening) this.body.focus({ preventScroll: true });
  }

  private fill(panel: PanelTab, state: State, { ranked, focus, now, period }: Moment): void {
    const articles = focus ? focus.seen : byTime(ranked);
    const title = (a: Article): string => headline(state, a).title;
    const signature =
      panel === "stories"
        ? JSON.stringify([ranked.map((s) => [s.story.key, s.outlets, title(s.story.lead)]), focus?.story.key])
        : JSON.stringify([articles.map((a) => title(a)), articles[0]?.url, state.country, state.translations.size, panel === "countries" ? "" : ageBand(articles[0]?.seenAt ?? null, now)]);
    const subject = `${panel} ${panel === "stories" ? state.rank : (focus?.story.key ?? "")}`;
    if (signature === this.signature && subject === this.subject) return;
    const top = subject === this.subject ? this.body.scrollTop : 0;
    const drawn = subject === this.subject ? this.rows.length : 0;
    const focused = subject === this.subject ? this.rows.findIndex((row) => row.contains(document.activeElement)) : -1;
    [this.signature, this.subject] = [signature, subject];

    if (panel === "stories") {
      this.show(ranked.length, (i) => this.story(ranked[i] as Standing, focus, state), drawn);
    } else if (panel === "reports") {
      const first = articles.length > 1 ? articles.at(-1) : null;
      this.show(articles.length, (i) => this.report(articles[i] as Article, first === articles[i], state, now, period.to), drawn);
    } else if (panel === "headlines") {
      const wordings = sameWords(articles.map(title));
      const most = wordings[0]?.[1] ?? 1;
      this.show(wordings.length, (i) => wording(...(wordings[i] as [string, number]), most), drawn);
    } else {
      // Every country stays listed, so that another can be picked.
      const { places, unplaced } = toPlaces(focus ? everywhere(focus, state) : articles);
      const most = places[0]?.outlets ?? 1;
      this.show(places.length, (i) => this.place(places[i] as (typeof places)[number], most, state, now), drawn);
      if (unplaced > 0) this.body.append(h("p", { className: "quiet-note" }, `${plural(unplaced, "report")} with no known country`));
    }
    if (this.left === 0 && this.rows.length === 0) this.body.append(h("p", { className: "quiet-note" }, "Nothing at this time."));
    this.body.scrollTop = top;
    if (focused >= 0) (this.rows[focused]?.querySelector<HTMLElement>("a, button") ?? this.body).focus({ preventScroll: true });
  }

  private show(count: number, make: (index: number) => HTMLElement, drawn: number): void {
    this.make = make;
    this.left = count;
    this.rows = [];
    this.list = h("ol", null);
    this.body.replaceChildren(this.list, this.more);
    this.addPage(Math.max(PAGE, drawn));
  }

  private addPage(count = PAGE): void {
    if (!this.make || !this.list) return;
    const start = this.rows.length;
    const next = Array.from({ length: Math.min(count, this.left) }, (_, i) => (this.make as (n: number) => HTMLElement)(start + i));
    this.rows.push(...next);
    this.left -= next.length;
    this.list.append(...next);
    // Watched afresh each time: a marker still in sight would not be reported again.
    this.nearEnd.unobserve(this.more);
    if (this.left > 0) this.nearEnd.observe(this.more);
  }

  private story({ story, outlets, countries }: Standing, focus: Standing | null, state: State): HTMLElement {
    const { image } = story.lead;
    const where = countries > 1 ? `${countries} countries` : (story.lead.country || "");
    const button = h(
      "button",
      { type: "button", className: "story" },
      h("span", { className: "story-title", dir: "auto" }, headline(state, story.lead).title),
      h("span", { className: "meta" }, h("span", null, outlets === 1 ? story.lead.domain : plural(outlets, "outlet")), h("span", null, where)),
    );
    if (image) {
      // Two stories can share a picture.
      const id = `${story.key} ${image}`;
      const picture = this.images.get(id) ?? thumbnail(image);
      this.images.set(id, picture);
      button.append(picture);
    }
    button.setAttribute("aria-pressed", String(story.key === focus?.story.key));
    button.addEventListener("click", () => this.events.pick(story.key));
    return h("li", null, button);
  }

  private report(article: Article, first: boolean, state: State, now: number, latest: number): HTMLElement {
    const { title, translated } = headline(state, article);
    const link = h("a", { className: "report", href: article.url, target: "_blank", rel: "noopener noreferrer", dir: "auto" }, title);
    const time = h("time", { className: `age-${ageBand(article.seenAt, now)}` }, article.seenAt === null ? "Unknown time" : formatMoment(article.seenAt, latest));
    if (article.seenAt !== null) {
      time.dateTime = new Date(article.seenAt).toISOString();
      time.title = new Date(article.seenAt).toLocaleString();
    }
    const meta = h("div", { className: "meta" }, time, h("span", null, article.domain), article.country && h("span", null, article.country), first && h("b", null, "First report"));
    if (isForeign(article)) {
      if (translated || state.originals.has(article.url)) {
        const swap = h("button", { type: "button", className: "link swap" }, translated ? `See original (${article.language})` : "See translation");
        swap.addEventListener("click", () => this.events.swap(article));
        meta.append(swap);
      }
      meta.append(h("a", { className: "link", href: translateUrl(article.url), target: "_blank", rel: "noopener noreferrer" }, "Read in English"));
    }
    return h("li", { className: "row" }, link, meta);
  }

  private place({ name, outlets, reports, newest }: Place, most: number, state: State, now: number): HTMLElement {
    const fill = h("span", { className: `fill age-${ageBand(newest, now)}` });
    fill.style.width = `${(100 * outlets) / most}%`;
    const button = h("button", { type: "button", className: "place" }, h("span", { className: "place-name" }, name), h("span", null, fill), h("b", null, outlets.toLocaleString()));
    button.title = `${plural(outlets, "outlet")}, ${plural(reports, "report")}`;
    button.setAttribute("aria-pressed", String(state.country === name));
    button.addEventListener("click", () => this.events.country(name));
    return h("li", null, button);
  }
}

/** Every report of a story up to now, whatever the country filter. */
export function everywhere(focus: Standing, state: State): Article[] {
  return focus.story.articles.filter(
    (a) => (state.language === null || a.language === state.language) && (state.at === null || (a.seenAt !== null && a.seenAt <= state.at)),
  );
}

export const byTime = (ranked: Standing[]): Article[] => ranked.flatMap((s) => s.seen).sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0));

/** Count headlines, ignoring case, punctuation and an outlet's name at the end. */
export function sameWords(titles: string[]): [title: string, count: number][] {
  const plain = (text: string): string => text.toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
  const known = new Set(titles.map(plain));
  const counts = new Map<string, { title: string; count: number }>();
  for (const title of titles) {
    const own = title.replace(/\s*[|｜].*$/, "") || title;
    const cut = /^(.*\S)\s+[-–—]\s*[^-–—]{2,40}$/.exec(own)?.[1];
    // A dash can also belong to the headline, so cut there only if others use what is left.
    const text = cut && known.has(plain(cut)) ? cut : own;
    const key = plain(text) || text;
    const held = counts.get(key);
    if (held) held.count++;
    else counts.set(key, { title: text, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).map(({ title, count }) => [title, count]);
}

function wording(title: string, count: number, most: number): HTMLElement {
  const fill = h("span", { className: "fill" });
  fill.style.width = `${(100 * count) / most}%`;
  return h("li", { className: "row wording" }, h("span", { dir: "auto" }, title), h("b", null, String(count)), fill);
}

function thumbnail(src: string): HTMLImageElement {
  const image = h("img", { alt: "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer", width: 88, height: 62 });
  image.addEventListener("error", () => (image.hidden = true));
  image.src = src;
  return image;
}

const translateUrl = (url: string): string =>
  `https://translate.google.com/translate?${new URLSearchParams({ sl: "auto", tl: "en", u: url })}`;

/** "162 outlets in 3 countries" */
export function extent(articles: Article[]): { outlets: number; where: string } {
  const countries = countBy(articles, "country");
  const where = countries.length === 0 ? "" : countries.length === 1 ? `in ${countries[0]?.[0]}` : `in ${countries.length} countries`;
  return { outlets: outlets(articles), where };
}
