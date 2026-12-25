import { ageBand, formatAge } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import { h } from "./dom.ts";

export interface FeedEvents {
  onSelect: (country: string) => void;
  onHover: (country: string | null) => void;
  /** The headline in English, if it is wanted and there is one. */
  english: (article: Article) => string | undefined;
}

export class Feed {
  private readonly list: HTMLOListElement;
  private readonly events: FeedEvents;
  private shown: Article[] = [];
  /** Articles whose original headline was asked for. */
  private readonly originals = new Set<string>();

  constructor(list: HTMLOListElement, events: FeedEvents) {
    this.list = list;
    this.events = events;
  }

  update(articles: Article[], selected: string | null, now: number, keepPlace = false): void {
    const same =
      articles.length === this.shown.length && articles.every((a, i) => a === this.shown[i]);
    if (!same) {
      const top = keepPlace ? this.list.scrollTop : 0;
      this.shown = articles;
      this.list.replaceChildren(...articles.map((a) => this.row(a, now)));
      this.list.scrollTop = top;
    } else {
      this.refreshHeadlines();
    }
    this.list.classList.toggle("one-country", selected !== null);
  }

  /** Show translations in place as they arrive, without rebuilding the list. */
  private refreshHeadlines(): void {
    this.list.querySelectorAll("li").forEach((row, i) => {
      const article = this.shown[i];
      if (article) this.headline(row, article);
    });
  }

  private headline(row: HTMLLIElement, article: Article): void {
    const link = row.querySelector(".headline");
    const swap = row.querySelector<HTMLButtonElement>(".swap");
    if (!link || !swap) return;
    const english = this.events.english(article);
    const original = english === undefined || this.originals.has(article.url);
    const title = original ? article.title : english;
    if (link.textContent !== title) link.textContent = title;
    swap.hidden = english === undefined;
    swap.textContent = original ? "See translation" : `See original (${article.language})`;
  }

  /** Keep "5 min ago" honest while the page stays open. */
  refreshAges(now: number): void {
    this.list.querySelectorAll("li").forEach((row, i) => {
      const article = this.shown[i];
      const time = row.querySelector("time");
      if (!article || !time) return;
      time.textContent = formatAge(article.seenAt, now);
      time.className = `age age-${ageBand(article.seenAt, now)}`;
    });
  }

  private row(article: Article, now: number): HTMLLIElement {
    const { country, language } = article;
    const time = h("time", { className: `age age-${ageBand(article.seenAt, now)}` }, formatAge(article.seenAt, now));
    if (article.seenAt !== null) {
      time.dateTime = new Date(article.seenAt).toISOString();
      time.title = new Date(article.seenAt).toLocaleString();
    }

    const place = country
      ? h("button", { type: "button", className: "place", title: `Show only ${country}` }, country)
      : null;
    place?.addEventListener("click", () => this.events.onSelect(country));

    const swap = h("button", { type: "button", className: "swap", hidden: true });
    swap.addEventListener("click", () => {
      if (!this.originals.delete(article.url)) this.originals.add(article.url);
      this.headline(row, article);
    });
    const foreign = language !== "" && language !== "English";
    const row = h(
      "li",
      null,
      h(
        "div",
        { className: "text" },
        h(
          "a",
          { className: "headline", href: article.url, target: "_blank", rel: "noopener noreferrer", dir: "auto" },
          article.title,
        ),
        h(
          "p",
          { className: "meta" },
          time,
          h("span", { className: "domain" }, article.domain),
          place,
          foreign && swap,
          foreign &&
            h(
              "a",
              { href: translateUrl(article.url), target: "_blank", rel: "noopener noreferrer" },
              "Read in English",
            ),
        ),
      ),
      article.image !== null && thumbnail(article.image),
    );
    this.headline(row, article);
    if (country) {
      row.addEventListener("pointerenter", () => this.events.onHover(country));
      row.addEventListener("pointerleave", () => this.events.onHover(null));
    }
    return row;
  }
}

function thumbnail(src: string): HTMLImageElement {
  const image = h("img", {
    alt: "",
    loading: "lazy",
    decoding: "async",
    referrerPolicy: "no-referrer",
    width: 88,
    height: 66,
  });
  image.addEventListener("error", () => image.remove());
  image.src = src;
  return image;
}

export function translateUrl(url: string): string {
  return `https://translate.google.com/translate?${new URLSearchParams({ sl: "auto", tl: "en", u: url })}`;
}
