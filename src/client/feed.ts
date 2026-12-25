import { ageBand, formatAge } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import { h } from "./dom.ts";

export interface FeedEvents {
  onSelect: (country: string) => void;
  onHover: (country: string | null) => void;
}

export class Feed {
  private readonly list: HTMLOListElement;
  private readonly events: FeedEvents;
  private shown: Article[] = [];

  constructor(list: HTMLOListElement, events: FeedEvents) {
    this.list = list;
    this.events = events;
  }

  update(articles: Article[], selected: string | null, now: number): void {
    const same =
      articles.length === this.shown.length && articles.every((a, i) => a === this.shown[i]);
    if (!same) {
      this.shown = articles;
      this.list.replaceChildren(...articles.map((a) => this.row(a, now)));
      this.list.scrollTop = 0;
    }
    this.list.classList.toggle("one-country", selected !== null);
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
          foreign &&
            h(
              "a",
              { href: translateUrl(article.url), target: "_blank", rel: "noopener noreferrer" },
              `Translate from ${language}`,
            ),
        ),
      ),
      article.image !== null && thumbnail(article.image),
    );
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
  const target = (navigator.language || "en").split("-")[0] ?? "en";
  return `https://translate.google.com/translate?${new URLSearchParams({ sl: "auto", tl: target, u: url })}`;
}
