import { idOf } from "../shared/links.ts";
import { reportPath } from "../shared/reports.ts";
import { sought } from "../shared/query.ts";
import type { Article } from "../shared/types.ts";
import { accounts, bestAccount, type Account } from "../shared/accounts.ts";
import { formatMoment } from "./dock.ts";
import { summaryButton } from "./briefing.ts";
import { byId, h, plural } from "./dom.ts";
import { icon } from "./icons.ts";
import { age, marked, outletButton, Pages, picture, siteName, starButton } from "./parts.ts";
import { extent, headline, isForeign, isSaved, sameStory, showPreviews, summaryOf, visibleStory, type Moment, type Standing, type State } from "./state.ts";

export interface StoryEvents {
  back: () => void;
  step: (by: 1 | -1) => void;
  replay: () => void;
  keep: (standing: Standing) => void;
  /** Switch one article between English and the original. */
  swap: (article: Article) => void;
  prefers: (article: Article) => boolean;
  country: (name: string | null) => void;
}

/** Different accounts shown before asking for more. */
const FIRST = 8;

/** One story to read: what it is, what each outlet says about it, and every report. */
export class StoryPage {
  private readonly root: HTMLElement;
  private readonly events: StoryEvents;
  private readonly pages: Pages;
  private signature = "";
  private displayed: Standing["story"] | null = null;
  private subject = "";
  private all = false;
  private latest: (() => void) | null = null;
  private image: HTMLElement | null = null;
  /** What the picture was made for. */
  private pictured = "";

  constructor(root: HTMLElement, events: StoryEvents) {
    this.root = root;
    this.events = events;
    this.pages = new Pages(40, () => this.latest?.());
  }

  update(state: State, moment: Moment): void {
    const { focus, now, ranked } = moment;
    if (!focus) return;
    if (focus.story !== this.displayed) {
      // A refresh can correct an account without changing its URL.
      this.displayed = focus.story;
      this.signature = this.pictured = "";
    }
    const draw = (force: boolean): void => {
      const signature = JSON.stringify([
        focus.story.key, focus.story.lead.url, focus.seen.map((a) => a.url), Math.floor(now / 60_000), state.country, state.english, state.translations.size, state.summaries.size,
        showPreviews(state) && state.previews?.[idOf(focus.story.key)], [...state.originals], state.aiAvailable, state.newsDesk, sameStory(state.kept, focus.story) !== undefined, this.all, ranked.length, focus.story.articles.map(this.events.prefers).filter(Boolean).length,
      ]);
      if (!force && signature === this.signature) return;
      this.signature = signature;
      // Redrawing must not lose the place of someone using the keyboard.
      const focused = this.root.contains(document.activeElement) ? this.controls().indexOf(document.activeElement as HTMLElement) : -1;
      this.draw(state, moment, focus);
      if (focused >= 0) this.controls()[focused]?.focus({ preventScroll: true });
    };
    this.latest = () => draw(true);
    if (focus.story.key !== this.subject) {
      [this.subject, this.all] = [focus.story.key, false];
      this.pages.reset();
      this.pictured = "";
    }
    const pictured = JSON.stringify([focus.story.key, focus.seen.map((a) => a.url)]);
    if (pictured !== this.pictured) {
      this.image = focus.seen.length ? picture(visibleStory(focus), "wide") : null;
      this.pictured = pictured;
    }
    draw(false);
  }

  private controls(): HTMLElement[] {
    return [...this.root.querySelectorAll<HTMLElement>("a, button, summary")];
  }

  private draw(state: State, { now, period, ranked }: Moment, focus: Standing): void {
    const { seen } = focus;
    const story = visibleStory(focus);
    const { events } = this;
    const { lead } = story;
    const words = state.view === "search" ? sought(state.query.q) : [];
    const preview = showPreviews(state) ? state.previews?.[idOf(focus.story.key)] : undefined;
    const { title, translated } = headline(state, lead);
    const button = (label: string, className: string, act: () => void, name?: Parameters<typeof icon>[0]): HTMLButtonElement => {
      const element = h("button", { type: "button", className }, name ? icon(name) : null, label);
      element.addEventListener("click", act);
      return element;
    };

    const heading = h("h2", { dir: "auto", tabIndex: -1, id: "story-title" }, ...marked(title, words));
    const { outlets, where } = extent(seen);
    const first = seen.findLast((a) => a.seenAt !== null);
    const distinct = new Set(seen.map((a) => a.title.toLowerCase())).size;
    const facts =
      seen.length === 0
        ? h("p", { className: "facts" }, `No reports${state.country ? ` from ${state.country}` : ""}${state.at === null ? "." : ` by ${formatMoment(state.at, period.to)}.`}`)
        : h("p", { className: "facts" }, age(seen[0]?.seenAt ?? null, now), h("span", null, h("b", null, plural(outlets, "outlet")), ` ${where}`), first?.seenAt ? h("span", null, `First seen ${formatMoment(first.seenAt, period.to)}`) : null);

    if (distinct < seen.length) facts.append(h("span", null, plural(distinct, "distinct headline")));
    const best = seen.length ? bestAccount(story, events.prefers) : null;
    const main = best ?? lead;
    const read = h("a", { className: "solid button", href: main.url, target: "_blank", rel: "noopener noreferrer", id: "read" }, `Read at ${siteName(main.domain)}`);
    const analyze = button("Analyze coverage", "outline", () => byId("analytics", HTMLButtonElement).click(), "chart");
    analyze.id = "story-analysis";
    const primary = h("div", { className: "reader-actions" }, seen.length > 0 && read,
      state.aiAvailable && !isSaved(state) && seen.length > 0 && summaryButton(state, focus),
      seen.length > 0 && focus.story.articles.length === 1 && outletButton(lead.domain),
      starButton(sameStory(state.kept, focus.story) !== undefined, () => events.keep(focus)));
    const actions = h("div", { className: "actions" },
      focus.story.articles.length > 1 && button("Watch it spread", "outline", events.replay, "play"),
      seen.length > 0 && analyze);

    const intro = best && h("div", { className: "intro" }, h("p", { dir: "auto" }, ...marked(summaryOf(state, best), words)), h("p", { className: "meta" }, h("span", null, `Summary by ${siteName(best.domain)}`), this.swap(state, best)));
    const parts: (HTMLElement | null)[] = [
      this.nav(ranked, story.key, button, state),
      preview ? h("a", { className: "desk-return", href: reportPath(preview) },
        h("span", null, "Read the AI report →"), preview.headline) : null,
      heading,
      translated ? h("p", { className: "meta" }, h("span", null, `Translated from ${lead.language}`), this.swap(state, lead)) : isForeign(lead) && state.originals.has(lead.url) ? h("p", { className: "meta" }, this.swap(state, lead)) : null,
      facts,
      primary,
      this.image,
      intro,
      actions,
    ];
    if (state.country) parts.push(h("p", { className: "only" }, `Only reports from ${state.country} are shown. `, button("Show all countries", "link", () => events.country(null))));

    const said = accounts(seen, events.prefers).filter((a) => a.article !== best || a.same.length > 0);
    // The summary above is not repeated, if no other outlet uses it.
    if (said.length > 1 || (said[0] && said[0].article !== best)) {
      const listed = this.all ? said : said.slice(0, FIRST);
      parts.push(h("h3", { id: "accounts-title" }, "What outlets say"), h("ol", { className: "accounts" }, ...listed.map((a) => this.account(a, state, now, words, title))));
      if (listed.length < said.length) {
        parts.push(button(`Show ${said.length - listed.length} more`, "outline", () => {
          this.all = true;
          this.latest?.();
        }));
      }
    }

    if (focus.story.articles.length > 1) {
      parts.push(h("h3", { id: "reports-title" }, `All ${plural(seen.length, "report")}`));
      const reports = h("ol", { className: "reports" }, ...seen.slice(0, this.pages.shown).map((a) => this.report(a, a === first, state, now, words)));
      parts.push(reports);
      this.root.replaceChildren(...parts.filter((p) => p !== null));
      this.pages.watch(reports, seen.length);
    } else this.root.replaceChildren(...parts.filter((p) => p !== null));
  }

  private nav(ranked: Standing[], key: string, button: (label: string, className: string, act: () => void, name?: Parameters<typeof icon>[0]) => HTMLButtonElement, state: State): HTMLElement {
    const at = ranked.findIndex((s) => s.story.key === key);
    const back = button(state.view === "search" ? "All results" : "All stories", "quiet", this.events.back, "left");
    back.id = "back";
    const [previous, next] = [button("Previous", "quiet", () => this.events.step(-1)), button("Next story", "quiet", () => this.events.step(1))];
    previous.id = "previous-story";
    next.id = "next-story";
    previous.disabled = at <= 0;
    next.disabled = at < 0 || at === ranked.length - 1;
    return h("nav", { className: "story-nav" }, back, h("span", { className: "steps" }, previous, next));
  }

  private account({ article, same }: Account, state: State, now: number, words: string[], title: string): HTMLElement {
    const own = headline(state, article).title;
    const site = h("a", { className: "site", href: article.url, target: "_blank", rel: "noopener noreferrer" }, siteName(article.domain));
    const others = same.length > 0 && h("details", null, h("summary", null, `${plural(same.length, "other")} with this text`), h("p", null, ...same.slice(0, 60).flatMap((a, i) => [i > 0 ? ", " : "", h("a", { href: a.url, target: "_blank", rel: "noopener noreferrer" }, siteName(a.domain))]), same.length > 60 && ` and ${same.length - 60} more`));
    return h(
      "li",
      { className: this.events.prefers(article) ? "is-preferred" : "" },
      h("p", { className: "meta" }, site, article.country !== "" && h("span", null, article.country), age(article.seenAt, now), article.inText && h("span", null, "Matched in article text"), this.swap(state, article), outletButton(article.domain)),
      own.toLowerCase() !== title.toLowerCase() && h("p", { className: "own-title", dir: "auto" }, ...marked(own, words)),
      h("p", { className: "account-text", dir: "auto" }, ...marked(summaryOf(state, article), words)),
      others,
    );
  }

  private report(article: Article, first: boolean, state: State, now: number, words: string[]): HTMLElement {
    const link = h("a", { className: "report", href: article.url, target: "_blank", rel: "noopener noreferrer", dir: "auto" }, ...marked(headline(state, article).title, words));
    return h(
      "li",
      null,
      link,
      h(
        "p",
        { className: "meta" },
        age(article.seenAt, now),
        h("span", null, siteName(article.domain)),
        article.country !== "" && h("span", null, article.country),
        first && h("b", null, "First report"),
        this.swap(state, article),
        isForeign(article) && h("a", { href: translateUrl(article.url), target: "_blank", rel: "noopener noreferrer" }, "Read in English"),
        outletButton(article.domain),
      ),
    );
  }

  private swap(state: State, article: Article): HTMLElement | null {
    const original = state.originals.has(article.url);
    if (!isForeign(article) || !(original || headline(state, article).translated)) return null;
    const button = h("button", { type: "button", className: "link swap" }, original ? "See translation" : `See original (${article.language})`);
    button.addEventListener("click", () => this.events.swap(article));
    return button;
  }
}

const translateUrl = (url: string): string => `https://translate.google.com/translate?${new URLSearchParams({ sl: "auto", tl: "en", u: url })}`;
