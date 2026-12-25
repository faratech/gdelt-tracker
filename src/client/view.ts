import type { Story } from "../shared/stories.ts";
import { formatAge, HOUR, TIMESPANS } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import type { Failure } from "./api.ts";
import { byId, h, plural, storage } from "./dom.ts";
import { Feed } from "./feed.ts";
import { icon, type IconName } from "./icons.ts";
import { hasForeign } from "./loader.ts";
import { NewsMap, toPlaces } from "./map.ts";
import type { SavedSearches } from "./saved.ts";
import { countBy, filtered, period, sortOf, visibleStories, type Sort, type State } from "./state.ts";
import { formatRange, Timeline } from "./timeline.ts";

export const el = {
  layout: byId("layout", HTMLElement),
  home: byId("home", HTMLAnchorElement),
  search: byId("search", HTMLFormElement),
  q: byId("q", HTMLInputElement),
  suggestions: byId("suggestions", HTMLDataListElement),
  save: byId("save", HTMLButtonElement),
  timespan: byId("timespan", HTMLFieldSetElement),
  tabs: byId("tabs", HTMLFieldSetElement),
  mode: byId("mode", HTMLFieldSetElement),
  theme: byId("theme", HTMLButtonElement),
  toggleFeed: byId("toggle-feed", HTMLButtonElement),
  mapNote: byId("map-note", HTMLParagraphElement),
  placeBars: byId("place-bars", HTMLOListElement),
  saved: byId("saved", HTMLDivElement),
  summary: byId("summary", HTMLHeadingElement),
  status: byId("status", HTMLSpanElement),
  about: byId("about", HTMLButtonElement),
  aboutText: byId("about-text", HTMLDivElement),
  refresh: byId("refresh", HTMLButtonElement),
  country: byId("country", HTMLSelectElement),
  language: byId("language", HTMLSelectElement),
  sort: byId("sort", HTMLSelectElement),
  englishRow: byId("english-row", HTMLLabelElement),
  english: byId("english", HTMLInputElement),
  translating: byId("translating", HTMLSpanElement),
  chips: byId("chips", HTMLDivElement),
  spreadAxis: byId("spread-axis", HTMLDivElement),
  newArticles: byId("new-articles", HTMLButtonElement),
  notice: byId("notice", HTMLDivElement),
  progress: byId("progress", HTMLDivElement),
};

const TOPICS = ["climate change", "election", "earthquake", "economy", "technology", "football"];
const BARS = 8;
const SORTS: [Sort, string][] = [
  ["newest", "Newest first"],
  ["covered", "Most covered"],
  ["relevance", "Best match"],
  ["country", "By country"],
];

/** What people can do from inside the rendered parts. */
export interface Actions {
  selectCountry: (country: string | null) => void;
  searchOnlyCountry: () => void;
  openStory: (key: string | null) => void;
  setRange: (range: State["range"]) => void;
  setLanguage: (language: string | null) => void;
  clearFilters: () => void;
  search: (query: Partial<State["query"]>) => void;
  retry: () => void;
}

/** Draws the state on the page. */
export class PageView {
  readonly map: NewsMap;
  private readonly timeline: Timeline;
  private readonly feed: Feed;
  private readonly state: State;
  private readonly saved: SavedSearches;
  private readonly actions: Actions;
  private allPlaces = false;

  constructor(state: State, saved: SavedSearches, actions: Actions, dark: boolean) {
    this.state = state;
    this.saved = saved;
    this.actions = actions;
    this.map = new NewsMap(byId("map", HTMLDivElement), dark, actions.selectCountry);
    this.timeline = new Timeline(byId("timeline", HTMLDivElement), actions.setRange);
    this.feed = new Feed(byId("feed", HTMLOListElement), {
      onSelect: actions.selectCountry,
      onHover: (country) => this.map.highlight(country),
      onOpen: actions.openStory,
      english: (article) => (state.english ? state.translations.get(article.url) : undefined),
    });
  }

  render(keepPlace = false): void {
    const now = Date.now();
    const { state } = this;
    const { data } = state;
    const home = state.view === "home";
    const stories = visibleStories(state);
    const articles = stories.flatMap((s) => s.articles);

    document.title = home ? "GDELT tracker" : `${state.query.q} | GDELT tracker`;
    document.body.classList.toggle("is-home", home);
    if (document.activeElement !== el.q) el.q.value = home ? "" : state.query.q;
    check(el.timespan, state.query.timespan);
    check(el.mode, state.mode);
    el.timespan.hidden = home;
    el.layout.classList.toggle("is-loading", state.loading);
    el.layout.setAttribute("aria-busy", String(state.loading));
    el.progress.hidden = !state.loading && !state.adding;
    el.refresh.disabled = state.loading;

    const { places, unplaced } = toPlaces(filtered(state, "country"));
    this.map.update(places, state.mode, state.country, now);
    this.renderMapNote(unplaced);
    this.renderPlaces(places);

    const { from, to } = period(state);
    this.timeline.update(filtered(state, "range"), to - from, to, state.range, data?.coveredFrom ?? null);

    // The menus offer what the whole list holds, not only the open story.
    const closed = { ...state, open: null };
    options(el.country, "All countries", countBy(filtered(closed, "country"), "country"), state.country);
    options(el.language, "All languages", countBy(filtered(closed, "language"), "language"), state.language);
    el.language.hidden = !state.language && el.language.options.length < 3;
    renderSorts(home, sortOf(state));
    el.englishRow.hidden = !data?.translates || !hasForeign(data.articles);
    el.english.checked = state.english;

    this.renderSaved();
    this.renderSummary(stories, articles, now);
    this.renderChips();
    this.renderNotice(stories);
    this.renderList(stories, keepPlace, now);
  }

  renderHeadlines(): void {
    this.renderList(visibleStories(this.state), true, Date.now());
  }

  private renderList(stories: Story[], keepPlace: boolean, now: number): void {
    const { state } = this;
    el.translating.textContent = state.translating ? "translating…" : "";
    const span = period(state);
    const spread = stories.some((s) => s.articles.length > 1);
    el.spreadAxis.replaceChildren(...(spread ? axis(span.to - span.from) : []));
    this.feed.update({
      stories,
      open: state.open,
      country: state.country,
      period: span,
      now,
      lead: state.view === "home" && !state.country && sortOf(state) === "covered",
      keepPlace,
    });
  }

  /** Called every minute, so that ages stay right. */
  refreshAges(): void {
    if (!this.state.data) return;
    const now = Date.now();
    this.feed.refreshAges(now);
    const stories = visibleStories(this.state);
    this.renderSummary(stories, stories.flatMap((s) => s.articles), now);
  }

  private renderMapNote(unplaced: number): void {
    const { state } = this;
    if (state.open) {
      const all = h("button", { type: "button", className: "link" }, "Show all stories");
      all.addEventListener("click", () => this.actions.openStory(null));
      el.mapNote.replaceChildren("Showing the open story only. ", all);
      el.mapNote.hidden = false;
      return;
    }
    el.mapNote.hidden = unplaced === 0;
    el.mapNote.textContent = `${plural(unplaced, "article")} with no known country`;
  }

  private renderPlaces(places: { name: string; count: number }[]): void {
    const max = Math.max(1, ...places.map((p) => p.count));
    const shown = this.allPlaces ? places : places.slice(0, BARS);
    const rows = shown.map(({ name, count }) => {
      const bar = h("span", { className: "bar-fill" });
      bar.style.setProperty("--size", String(count / max));
      const button = h(
        "button",
        { type: "button", title: `${plural(count, "article")} from ${name}` },
        h("span", { className: "bar-name" }, name),
        h("span", { className: "bar-track" }, bar),
        h("span", { className: "bar-count" }, count.toLocaleString()),
      );
      button.setAttribute("aria-pressed", String(this.state.country === name));
      button.addEventListener("click", () => this.actions.selectCountry(name));
      button.addEventListener("pointerenter", () => this.map.highlight(name));
      button.addEventListener("pointerleave", () => this.map.highlight(null));
      return h("li", null, button);
    });
    if (places.length > BARS) {
      const toggle = h("button", { type: "button", className: "link" }, this.allPlaces ? "Show fewer" : `Show all ${places.length}`);
      toggle.addEventListener("click", () => {
        this.allPlaces = !this.allPlaces;
        this.renderPlaces(places);
        el.placeBars.querySelector<HTMLElement>(".link")?.focus();
      });
      rows.push(h("li", { className: "bar-more" }, toggle));
    }
    el.placeBars.replaceChildren(...rows);
  }

  renderSaved(): void {
    const { state } = this;
    const list = this.saved.all();
    const isSaved = state.view === "search" && this.saved.find(state.query) !== undefined;
    el.save.hidden = state.view === "home";
    setIcon(el.save, "star", isSaved ? "Remove from saved searches" : "Save this search");
    el.save.setAttribute("aria-pressed", String(isSaved));

    el.suggestions.replaceChildren(
      ...list.map(({ query, fresh }) => h("option", { value: query.q, label: fresh ? `Saved, ${fresh} new` : "Saved" })),
      ...TOPICS.filter((t) => !list.some((s) => s.query.q === t)).map((t) => h("option", { value: t })),
    );

    el.saved.hidden = state.view !== "home";
    if (state.view !== "home") return;
    const link = (text: string, query: State["query"], fresh: number | null): HTMLElement => {
      const button = h("button", { type: "button", className: "pill" }, text, fresh ? h("b", null, `${fresh} new`) : null);
      button.addEventListener("click", () => this.actions.search(query));
      return button;
    };
    const pills =
      list.length > 0
        ? list.map(({ query, fresh }) =>
            link(
              `${query.q}${query.country ? `, ${query.country.name}` : ""}${query.timespan === "24h" ? "" : `, ${TIMESPANS[query.timespan].label}`}`,
              query,
              fresh,
            ),
          )
        : TOPICS.map((q) => link(q, { q, timespan: "24h", country: null }, null));
    el.saved.replaceChildren(h("span", null, list.length > 0 ? "Saved" : "Try"), ...pills);
  }

  private renderSummary(stories: Story[], articles: Article[], now: number): void {
    const { state } = this;
    const { data } = state;
    el.about.hidden = !data || data.articles.length === 0;
    if (!data) {
      const waiting = state.view === "home" ? "Finding the most covered stories" : `Searching for ${state.query.q}`;
      el.summary.textContent = state.loading ? waiting : "No results";
      el.status.textContent = state.loading && state.view === "search" ? "GDELT can take up to a minute when it is busy." : "";
      return;
    }
    const countries = countBy(articles, "country");
    const where = countries.length === 1 ? countries[0]?.[0] : plural(countries.length, "country", "countries");
    if (stories.length === 0) el.summary.textContent = state.view === "home" ? "Search the news" : "No articles";
    else if (state.view === "home" && !state.country && !state.range) {
      const time = state.hours > 48 ? `${Math.round(state.hours / 24)} days` : `${state.hours} hours`;
      el.summary.textContent = `Most covered in the last ${time}`;
    } else el.summary.textContent = `${plural(stories.length, "story", "stories")} from ${where}`;

    const parts: string[] = [];
    if (data.sample) parts.push("Recorded articles about earthquakes, not live news.");
    if (data.stale) parts.push("GDELT is not answering, so this is an earlier result.");
    const updated = `updated ${formatAge(data.fetchedAt, now).toLowerCase()}`;
    if (articles.length > 0) parts.push(`${plural(articles.length, "article")}, ${updated}.`);
    if (state.adding) parts.push("Checking GDELT for more…");
    else if (data.pending && state.failure) {
      const how = state.failure.code === "upstream_busy" ? "busy" : "not answering";
      parts.push(`GDELT's full search is ${how}${state.retrying ? ", so this page will try it again" : ""}.`);
    }
    el.status.textContent = parts.join(" ");
    el.status.classList.toggle("is-warning", data.stale || data.sample);
    el.aboutText.replaceChildren(...completeness(state).map((text) => h("p", null, text)));
  }

  private renderChips(): void {
    const { state, actions } = this;
    const chips: HTMLElement[] = [];
    const chip = (label: string, remove: () => void): void => {
      const button = h("button", { type: "button", className: "chip" }, label, icon("close"));
      button.setAttribute("aria-label", `Remove filter: ${label}`);
      button.addEventListener("click", remove);
      chips.push(button);
    };
    if (state.country) chip(state.country, () => actions.selectCountry(null));
    if (state.language) chip(state.language, () => actions.setLanguage(null));
    if (state.range) chip(formatRange(state.range), () => actions.setRange(null));
    if (state.view === "search" && state.country && !state.query.country && state.data?.capped) {
      const button = h("button", { type: "button", className: "link" }, `Search for more from ${state.country}`);
      button.addEventListener("click", actions.searchOnlyCountry);
      chips.push(button);
    }
    el.chips.replaceChildren(...chips);
  }

  private renderNotice(stories: Story[]): void {
    const { state, actions } = this;
    const { data } = state;
    const show = (title: string, advice: string, ...buttons: (HTMLElement | null)[]): void => {
      el.notice.replaceChildren(
        h("div", { className: "notice" }, h("h3", null, title), h("p", null, advice), h("div", { className: "row" }, ...buttons)),
      );
    };
    const button = (label: string, act: () => void, main = false): HTMLElement => {
      const element = h("button", { type: "button", className: main ? "solid" : "" }, label);
      element.addEventListener("click", act);
      return element;
    };

    // Quick results stand by themselves; the status line says what is missing.
    if (state.failure && !data?.pending) {
      const { title, advice } = explain(state.failure, state.retrying);
      const again = state.failure.code === "bad_request" ? null : button(state.retrying ? "Try now" : "Try again", actions.retry, true);
      return show(title, advice, again);
    }
    if (state.loading || !data || stories.length > 0) return el.notice.replaceChildren();
    if (state.stories.length > 0) {
      return show(
        "Nothing loaded matches these filters",
        "Remove a filter to see the rest.",
        button("Clear filters", actions.clearFilters, true),
        state.view === "search" && state.country && !state.query.country
          ? button(`Search only ${state.country}`, actions.searchOnlyCountry)
          : null,
      );
    }
    if (state.view === "home") {
      return show("Search for a topic to begin", "This server does not keep the articles needed to work out the most covered stories.");
    }
    const { q, country, timespan } = state.query;
    if (data.sample) {
      return show(
        `Nothing about ${q} in the sample data`,
        "This copy holds only recorded articles about earthquakes, and does not contact GDELT. Searches for other topics need the live version.",
        button("Show the earthquake articles", () => actions.search({ q: "earthquake", timespan: "7d" }), true),
      );
    }
    show(
      `Nothing about ${q}${country ? ` from ${country.name}` : ""} in the ${TIMESPANS[timespan].description}`,
      "Several words are searched as an exact phrase, so fewer words find more.",
      timespan === "7d" ? null : button("Search the last 7 days", () => actions.search({ timespan: "7d" }), true),
      country ? button("Search all countries", () => actions.selectCountry(null)) : null,
    );
  }
}

/** What the results leave out, in full. The status line has room only for the essentials. */
function completeness(state: State): string[] {
  const { data } = state;
  if (!data) return [];
  if (data.sample) return ["These are recorded articles for trying the page out. The dates are shifted to look recent."];
  if (state.view === "home") {
    return [
      "These are English-language stories reported by at least 5 outlets in 3 countries, found by comparing headlines. The widest coverage comes first.",
      "Only one report from each outlet is counted. News in other languages is included when you search.",
    ];
  }
  const lines = ["Reports with similar headlines are shown as one story. This is done by a program, so now and then a story is split or two are joined."];
  if (data.pending) {
    lines.push("So far these match in the headline or summary, from the last 24 hours. GDELT's own search also reads the full text of articles, and is added when it answers.");
  } else {
    lines.push("These come from GDELT's search of full articles, and from headlines and summaries in the last 24 hours.");
  }
  if (data.capped) lines.push("There were more articles than are shown here. A shorter period or a single country shows more of them.");
  if (data.coveredFrom !== null) lines.push(`Coverage is incomplete before ${new Date(data.coveredFrom).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}. The chart marks this period.`);
  return lines;
}

function axis(ms: number): HTMLElement[] {
  const hours = Math.round(ms / HOUR);
  const start = hours === 1 ? "1 hour ago" : hours > 48 ? `${hours / 24} days ago` : `${hours} hours ago`;
  return [h("span", null, start), h("span", null, "Now")];
}

function explain(failure: Failure, retrying: boolean): { title: string; advice: string } {
  const wait = "retryAfter" in failure && failure.retryAfter ? `about ${failure.retryAfter} seconds` : "a moment";
  switch (failure.code) {
    case "bad_request":
      return { title: "That search did not work", advice: failure.message };
    case "rate_limited":
      return { title: "Too many searches in a minute", advice: `Wait ${wait}, then try again.` };
    case "upstream_busy":
      return {
        title: "GDELT is busy",
        advice: `GDELT limits how often it can be asked, and that limit has been reached. ${retrying ? `This page will try again in ${wait}.` : `Try again in ${wait}.`}`,
      };
    case "upstream_failed":
      return { title: "GDELT did not answer", advice: `The service may be down for now. Try again in ${wait}.` };
    case "offline":
      return { title: "No connection", advice: "Check your internet connection, then try again." };
    default:
      return { title: "The search failed", advice: `${failure.message} Try again in ${wait}.` };
  }
}

function options(select: HTMLSelectElement, all: string, counts: [string, number][], selected: string | null): void {
  const entries = [...counts];
  // Keep the chosen value in the list even when nothing matches it.
  if (selected && !entries.some(([name]) => name === selected)) entries.unshift([selected, 0]);
  select.replaceChildren(
    h("option", { value: "" }, all),
    ...entries.map(([name, count]) => h("option", { value: name }, `${name} (${count})`)),
  );
  select.value = selected ?? "";
}

function renderSorts(home: boolean, chosen: Sort): void {
  // Best match compares headlines with the searched words, and the home page has none.
  const sorts = SORTS.filter(([value]) => !home || value !== "relevance");
  if (el.sort.options.length !== sorts.length) {
    el.sort.replaceChildren(...sorts.map(([value, label]) => h("option", { value }, label)));
  }
  el.sort.value = chosen;
}

export function check(fieldset: HTMLFieldSetElement, value: string): void {
  for (const input of fieldset.querySelectorAll("input")) input.checked = input.value === value;
}

export function setIcon(button: HTMLButtonElement, name: IconName, label: string): void {
  if (button.getAttribute("aria-label") === label) return;
  button.replaceChildren(icon(name));
  button.setAttribute("aria-label", label);
  button.title = label;
}

export const prefersEnglish = (): boolean => storage.get("english") !== "0";
