import type { Story } from "../shared/stories.ts";
import { ageBand, formatAge } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import { h, plural } from "./dom.ts";
import { icon } from "./icons.ts";
import type { TimeRange } from "./state.ts";

export interface FeedEvents {
  onSelect: (country: string) => void;
  onHover: (country: string | null) => void;
  onOpen: (story: string | null) => void;
  /** The headline in English, if it is wanted and there is one. */
  english: (article: Article) => string | undefined;
}

export interface FeedView {
  stories: Story[];
  open: string | null;
  country: string | null;
  /** The period the marks are drawn against, the same for every story. */
  period: TimeRange;
  now: number;
  /** Give the first story more room. */
  lead: boolean;
  keepPlace: boolean;
}

/** Rows drawn at a time. More are added near the end of the list. */
const PAGE = 40;
const REPORTS = 25;
/** Columns of marks across the period. */
const SPREAD_BINS = 96;

interface Row {
  element: HTMLLIElement;
  /** Headlines and times inside it, to keep up to date. */
  headlines: { article: Article; link: HTMLAnchorElement; swap: HTMLButtonElement | null }[];
  times: { article: Article; time: HTMLTimeElement }[];
}

export class Feed {
  private readonly list: HTMLOListElement;
  private readonly events: FeedEvents;
  private readonly more = h("li", { className: "more" });
  private readonly nearEnd: IntersectionObserver;
  private view: FeedView | null = null;
  private signature = "";
  private rows: Row[] = [];
  /** Articles whose original headline was asked for. */
  private readonly originals = new Set<string>();

  constructor(list: HTMLOListElement, events: FeedEvents) {
    this.list = list;
    this.events = events;
    this.more.setAttribute("aria-hidden", "true");
    this.nearEnd = new IntersectionObserver(
      (seen) => {
        // Several may arrive at once on a busy page, and only the last still holds.
        if (seen.at(-1)?.isIntersecting) this.addPage();
      },
      { rootMargin: "800px" },
    );
  }

  update(view: FeedView): void {
    const signature = JSON.stringify([
      view.lead, view.period.from, view.stories.map((s) => [s.key, s.articles.length, s.lead.url]),
    ]);
    const before = this.view;
    this.view = view;
    this.list.classList.toggle("one-country", view.country !== null);
    if (signature === this.signature) {
      if (before?.open !== view.open) this.reopen(before?.open ?? null);
      this.refreshHeadlines();
      return;
    }
    this.signature = signature;
    const scroller = this.scroller();
    const top = view.keepPlace ? scroller.scrollTop : 0;
    const count = view.keepPlace ? Math.max(PAGE, this.rows.length) : PAGE;
    this.rows = [];
    this.list.replaceChildren();
    this.addPage(count);
    scroller.scrollTop = top;
  }

  /** On a phone the whole panel scrolls, not only the list. */
  private scroller(): HTMLElement {
    const panel = this.list.parentElement;
    return panel && getComputedStyle(panel).overflowY === "auto" ? panel : this.list;
  }

  private addPage(count = PAGE): void {
    if (!this.view) return;
    const start = this.rows.length;
    const next = this.view.stories.slice(start, start + count);
    const rows = next.map((story, i) => this.row(story, start + i));
    this.rows.push(...rows);
    this.more.remove();
    this.list.append(...rows.map((r) => r.element));
    // Watched afresh each time: a marker still in sight would not be reported again.
    this.nearEnd.unobserve(this.more);
    if (this.rows.length < this.view.stories.length) {
      this.list.append(this.more);
      this.nearEnd.observe(this.more);
    }
  }

  /** Close the row that was open and open the one that is now, without rebuilding the rest. */
  private reopen(before: string | null): void {
    const { stories = [], open = null } = this.view ?? {};
    stories.forEach((story, i) => {
      const old = this.rows[i];
      if (!old || (story.key !== before && story.key !== open)) return;
      const focused = old.element.contains(document.activeElement);
      const row = this.row(story, i);
      old.element.replaceWith(row.element);
      this.rows[i] = row;
      if (focused) row.element.querySelector<HTMLElement>(".spread")?.focus({ preventScroll: true });
    });
  }

  /** Show translations in place as they arrive, without rebuilding the list. */
  private refreshHeadlines(): void {
    for (const row of this.rows) for (const item of row.headlines) this.headline(item);
  }

  private headline({ article, link, swap }: Row["headlines"][number]): void {
    const english = this.events.english(article);
    const original = english === undefined || this.originals.has(article.url);
    const title = original ? article.title : english;
    if (link.textContent !== title) link.textContent = title;
    if (!swap) return;
    swap.hidden = english === undefined;
    swap.textContent = original ? "See translation" : `See original (${article.language})`;
  }

  /** Keep "5 min ago" honest while the page stays open. */
  refreshAges(now: number): void {
    for (const row of this.rows) {
      for (const { article, time } of row.times) {
        time.textContent = formatAge(article.seenAt, now);
        time.className = `age age-${ageBand(article.seenAt, now)}`;
      }
    }
  }

  private row(story: Story, index: number): Row {
    const { open = null, period = { from: 0, to: 1 }, now = 0, lead = false } = this.view ?? {};
    const isOpen = story.key === open;
    const article = story.lead;
    const row: Row = { element: h("li", { className: "story" }), headlines: [], times: [] };
    if (lead && index === 0) row.element.classList.add("is-lead");
    if (isOpen) row.element.classList.add("is-open");

    const foreign = article.language !== "" && article.language !== "English";
    const swap = foreign ? h("button", { type: "button", className: "swap", hidden: true }) : null;
    const link = headlineLink(article, "headline");
    const item = { article, link, swap };
    swap?.addEventListener("click", () => {
      if (!this.originals.delete(article.url)) this.originals.add(article.url);
      this.headline(item);
    });
    row.headlines.push(item);
    this.headline(item);

    row.element.append(
      h("h3", null, link),
      this.meta(row, article, now, swap, foreign),
      ...(article.image ? [thumbnail(article.image)] : []),
    );
    if (story.articles.length > 1) {
      const toggle = h(
        "button",
        { type: "button", className: "spread" },
        spreadMarks(story.articles, period, now),
        h("span", null, spreadLabel(story), icon("chevron")),
      );
      toggle.setAttribute("aria-expanded", String(isOpen));
      toggle.addEventListener("click", () => this.events.onOpen(isOpen ? null : story.key));
      row.element.append(toggle);
      if (isOpen) row.element.append(this.reports(row, story, now));
    }
    if (article.country) {
      row.element.addEventListener("pointerenter", () => this.events.onHover(article.country));
      row.element.addEventListener("pointerleave", () => this.events.onHover(null));
    }
    return row;
  }

  private meta(row: Row, article: Article, now: number, ...extra: [HTMLElement | null, boolean]): HTMLElement {
    const [swap, foreign] = extra;
    const time = h("time", { className: `age age-${ageBand(article.seenAt, now)}` }, formatAge(article.seenAt, now));
    if (article.seenAt !== null) {
      time.dateTime = new Date(article.seenAt).toISOString();
      time.title = new Date(article.seenAt).toLocaleString();
    }
    row.times.push({ article, time });
    const { country } = article;
    const place = country
      ? h("button", { type: "button", className: "place", title: `Show only ${country}` }, country)
      : null;
    place?.addEventListener("click", () => this.events.onSelect(country));
    return h(
      "p",
      { className: "meta" },
      time,
      h("span", { className: "domain" }, article.domain),
      place,
      swap,
      foreign && h("a", { href: translateUrl(article.url), target: "_blank", rel: "noopener noreferrer" }, "Read in English"),
    );
  }

  /** Every report of an open story, newest first. */
  private reports(row: Row, story: Story, now: number): HTMLElement {
    const list = h("ol", { className: "reports" });
    const add = (articles: Article[]): void => {
      for (const article of articles) {
        const link = headlineLink(article, "report");
        const item = { article, link, swap: null };
        row.headlines.push(item);
        this.headline(item);
        list.append(h("li", null, link, this.meta(row, article, now, null, false)));
      }
    };
    add(story.articles.slice(0, REPORTS));
    const rest = story.articles.slice(REPORTS);
    if (rest.length > 0) {
      const all = h("button", { type: "button" }, `Show ${rest.length} more`);
      const last = h("li", null, all);
      all.addEventListener("click", () => {
        last.remove();
        add(rest);
        list.children[REPORTS]?.querySelector("a")?.focus();
      });
      list.append(last);
    }
    return list;
  }
}

function headlineLink(article: Article, className: string): HTMLAnchorElement {
  return h("a", { className, href: article.url, target: "_blank", rel: "noopener noreferrer", dir: "auto" }, article.title);
}

function spreadLabel({ outlets, countries, articles }: Story): string {
  if (outlets === 1) return `${articles.length} similar reports`;
  if (countries < 2) return plural(outlets, "outlet");
  return `${plural(outlets, "outlet")} in ${countries} countries`;
}

/** Marks showing when outlets picked a story up. Every story uses the same scale, so they can be compared. */
function spreadMarks(articles: Article[], { from, to }: TimeRange, now: number): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const bins = new Map<number, { count: number; newest: number }>();
  for (const { seenAt } of articles) {
    if (seenAt === null) continue;
    const at = Math.floor(((seenAt - from) / (to - from)) * SPREAD_BINS);
    const bin = Math.max(0, Math.min(SPREAD_BINS - 1, at));
    const held = bins.get(bin) ?? { count: 0, newest: 0 };
    bins.set(bin, { count: held.count + 1, newest: Math.max(held.newest, seenAt) });
  }
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "marks");
  svg.setAttribute("aria-hidden", "true");
  for (const [bin, { count, newest }] of bins) {
    // One outlet is a short mark; ten or more reach the top.
    const height = Math.min(1, 0.28 + 0.72 * (Math.log(count) / Math.log(10))) * 100;
    const mark = document.createElementNS(ns, "rect");
    mark.setAttribute("x", `${(bin / SPREAD_BINS) * 100}%`);
    mark.setAttribute("y", `${100 - height}%`);
    mark.setAttribute("width", "3");
    mark.setAttribute("height", `${height}%`);
    mark.setAttribute("class", `age-${ageBand(newest, now)}`);
    svg.append(mark);
  }
  return svg;
}

function thumbnail(src: string): HTMLImageElement {
  const image = h("img", { alt: "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer", width: 120, height: 80 });
  image.addEventListener("error", () => image.remove());
  image.src = src;
  return image;
}

export function translateUrl(url: string): string {
  return `https://translate.google.com/translate?${new URLSearchParams({ sl: "auto", tl: "en", u: url })}`;
}
