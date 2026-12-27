// Pieces that the list and the open story have in common.
import { ageBand, formatAge } from "../shared/time.ts";
import type { Story } from "../shared/stories.ts";
import type { Article } from "../shared/types.ts";
import type { Illustration } from "./editorial.ts";
import { art, revealArt, type Size } from "./art.ts";
import { h, plural } from "./dom.ts";
import { icon } from "./icons.ts";

/** Text with the searched words marked. */
export function marked(text: string, words: string[]): (Node | string)[] {
  if (words.length === 0) return [text];
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
  // Short words only as whole words: "ai" is not in "said" or "air".
  // Capture the leading boundary separately for browsers without lookbehind.
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])((?:${escaped.join("|")})(?:s|es|'s|’s)?)(?![\\p{Script=Latin}\\p{N}])`, "giu");
  const parts: (Node | string)[] = [];
  let from = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(text.slice(from, match.index + match[1]!.length), h("mark", null, match[2]!));
    from = match.index + match[0].length;
  }
  return [...parts, text.slice(from)].filter((part) => part !== "");
}

/** The server may be set to show none. */
const PHOTOS = document.documentElement.dataset.photos !== "off";

/** A story's photo. If one cannot be loaded, another report's is tried, and then the page draws a picture itself. */
export function picture(story: Story, size: Size, illustration?: Illustration | null): HTMLElement | null {
  const sources = PHOTOS ? [...new Set([story.lead, ...story.articles].map((a) => a.image).filter((src) => src !== null))].slice(0, 4) : [];
  const [first] = sources;
  if (!first) return art(story, size, illustration);
  const image = h("img", { alt: "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer" });
  const frame = h("div", { className: `picture ${size}` }, image);
  const next = (): void => {
    sources.shift();
    if (sources[0]) image.src = sources[0];
    else {
      const drawn = art(story, size, illustration);
      if (drawn) {
        frame.replaceWith(drawn);
        if (drawn.isConnected) revealArt(drawn);
      } else frame.classList.add("is-empty");
    }
  };
  image.addEventListener("error", next);
  image.addEventListener("load", () => {
    // A tracking pixel or an icon is no picture.
    if (image.naturalWidth < 120 || image.naturalHeight < 80) next();
  });
  image.src = first;
  return frame;
}

export function age(seenAt: number | null, now: number): HTMLTimeElement {
  const time = h("time", { className: `age age-${ageBand(seenAt, now)}` }, formatAge(seenAt, now));
  if (seenAt !== null) {
    time.dateTime = new Date(seenAt).toISOString();
    time.title = new Date(seenAt).toLocaleString();
  }
  return time;
}

export const siteName = (domain: string): string => domain.replace(/^www\d?\./, "");

/** "bbc.co.uk, apnews.com and 48 others" */
export function namesOf(articles: Article[], first: Article, prefers: (a: Article) => boolean): string {
  const domains = [...new Set([first, ...articles.filter(prefers), ...articles].map((a) => siteName(a.domain)))];
  if (domains.length <= 2) return domains.join(" and ");
  return `${domains.slice(0, 2).join(", ")} and ${plural(domains.length - 2, "other")}`;
}

/** A button for what can be done with an outlet. The page draws one menu for all of them. */
export function outletButton(domain: string): HTMLButtonElement {
  const button = h("button", { type: "button", className: "plain small", title: "Prefer or hide this outlet" }, icon("more"));
  button.dataset.outlet = domain;
  button.setAttribute("aria-label", `Options for ${siteName(domain)}`);
  button.setAttribute("aria-haspopup", "dialog");
  return button;
}

export function starButton(kept: boolean, onClick: () => void): HTMLButtonElement {
  const button = h("button", { type: "button", className: "plain small star", title: kept ? "Remove from saved stories" : "Save this story" }, icon("bookmark"));
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", String(kept));
  button.addEventListener("click", onClick);
  return button;
}

/** Adds rows to a list as its end comes near. */
export class Pages {
  private readonly end = h("div", { className: "more" });
  private readonly nearEnd: IntersectionObserver;
  private readonly size: number;
  private readonly draw: () => void;
  shown: number;

  constructor(size: number, draw: () => void) {
    [this.size, this.shown, this.draw] = [size, size, draw];
    this.nearEnd = new IntersectionObserver(
      (seen) => {
        // Several may arrive at once on a busy page, and only the last still holds.
        if (!seen.at(-1)?.isIntersecting) return;
        this.shown += this.size;
        this.draw();
      },
      { rootMargin: "1200px" },
    );
  }

  reset(): void {
    this.shown = this.size;
  }

  /** Put the marker after a list, and watch it if there is more to draw. */
  watch(list: HTMLElement, total: number): void {
    if (this.end.previousElementSibling !== list) list.after(this.end);
    // Watched afresh each time: a marker still in sight would not be reported again.
    this.nearEnd.unobserve(this.end);
    if (total > this.shown) this.nearEnd.observe(this.end);
  }
}
