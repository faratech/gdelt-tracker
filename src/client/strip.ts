import type { Article } from "../shared/types.ts";
import { h, plural } from "./dom.ts";
import { Marks } from "./marks.ts";
import type { Moment, Rank, Standing } from "./state.ts";

interface Card {
  button: HTMLButtonElement;
  count: HTMLElement;
  title: HTMLElement;
  marks: Marks;
}

export interface StripView {
  moment: Moment;
  rank: Rank;
  title: (article: Article) => string;
  /** The reports to chart: those that pass the filters, whenever they were seen. */
  charted: (articles: Article[]) => Article[];
}

/** Cards drawn beyond each side of what is in view. */
const SPARE = 3;

/** A row of story cards that slide into their new places as the ranking changes. */
export class Strip {
  private readonly scroller: HTMLElement;
  private readonly track = h("div", { className: "track" });
  private readonly onPick: (key: string) => void;
  private readonly cards = new Map<string, Card>();
  private view: StripView | null = null;

  constructor(scroller: HTMLElement, onPick: (key: string) => void) {
    this.scroller = scroller;
    this.onPick = onPick;
    scroller.append(this.track);
    scroller.addEventListener("scroll", () => this.draw(), { passive: true });
    new ResizeObserver(() => this.draw()).observe(scroller);
    scroller.addEventListener("keydown", (event) => {
      const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (by === 0) return;
      event.preventDefault();
      const key = [...this.cards].find(([, c]) => c.button === document.activeElement)?.[0];
      this.step(by, key);
    });
  }

  update(view: StripView): void {
    this.view = view;
    this.draw();
  }

  /** Pick the next or the previous story. */
  step(by: number, from = this.view?.moment.focus?.story.key): void {
    const ranked = this.view?.moment.ranked ?? [];
    if (ranked.length === 0) return;
    const at = ranked.findIndex((s) => s.story.key === from);
    const index = at < 0 ? 0 : (at + by + ranked.length) % ranked.length;
    const key = ranked[index]?.story.key;
    if (!key) return;
    const inside = this.scroller.contains(document.activeElement);
    this.reveal(index);
    this.onPick(key);
    if (inside) this.cards.get(key)?.button.focus({ preventScroll: true });
  }

  toStart(): void {
    this.scroller.scrollLeft = 0;
  }

  /** The distance from one card to the next, which the style sheet sets. */
  private pitch(): number {
    return Number.parseFloat(getComputedStyle(this.scroller).getPropertyValue("--pitch")) || 254;
  }

  private reveal(index: number): void {
    const pitch = this.pitch();
    const left = index * pitch;
    const { scrollLeft, clientWidth } = this.scroller;
    if (left >= scrollLeft && left + pitch * 1.3 <= scrollLeft + clientWidth) return;
    this.scroller.scrollLeft = Math.max(0, left - pitch);
    this.draw();
  }

  /** A search can have a thousand stories, so only the cards near the view exist. */
  private draw(): void {
    if (!this.view) return;
    const { moment, rank, title, charted } = this.view;
    const pitch = this.pitch();
    const { ranked, focus } = moment;
    this.track.style.width = `${ranked.length * pitch}px`;
    const first = Math.max(0, Math.floor(this.scroller.scrollLeft / pitch) - SPARE);
    const last = Math.ceil((this.scroller.scrollLeft + this.scroller.clientWidth) / pitch) + SPARE;
    const shown = new Set<string>();
    ranked.slice(first, last).forEach((standing, i) => {
      const { key, lead, articles } = standing.story;
      shown.add(key);
      let card = this.cards.get(key);
      if (!card) {
        card = this.make(key);
        this.cards.set(key, card);
        this.track.append(card.button);
      }
      const picked = key === focus?.story.key;
      card.button.style.transform = `translateX(${(first + i) * pitch}px)`;
      card.button.setAttribute("aria-pressed", String(picked));
      card.button.tabIndex = picked || (!focus && first + i === 0) ? 0 : -1;
      setText(card.count, number(standing, rank));
      card.count.title = rank === "rising" ? `${plural(standing.rising, "outlet")} joined lately` : plural(standing.outlets, "outlet");
      setText(card.title, title(lead));
      card.marks.update(charted(articles), moment.period, moment.now);
    });
    for (const [key, card] of this.cards) {
      if (shown.has(key)) continue;
      card.button.remove();
      this.cards.delete(key);
    }
  }

  private make(key: string): Card {
    const card = { count: h("b", null), title: h("span", { className: "card-title", dir: "auto" }), marks: new Marks(20, 120, 24) };
    const button = h("button", { type: "button", className: "card" }, h("span", { className: "card-top" }, card.count, card.marks.svg), card.title);
    button.addEventListener("click", () => this.onPick(key));
    return { ...card, button };
  }
}

const number = (s: Standing, rank: Rank): string => (rank === "rising" ? `+${s.rising}` : s.outlets.toLocaleString());

function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}
