import { formatAge, TIMESPANS } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import type { Failure } from "./api.ts";
import { Dock, formatMoment } from "./dock.ts";
import { byId, h, plural, storage } from "./dom.ts";
import { Globe } from "./globe.ts";
import { icon, type IconName } from "./icons.ts";
import { hasForeign } from "./loader.ts";
import { byTime, everywhere, extent, Panel } from "./panel.ts";
import { toPlaces } from "./places.ts";
import type { SavedSearches } from "./saved.ts";
import { candidates, countBy, headline, look, passes, sameStory, type Moment, type PanelTab, type Rank, type State } from "./state.ts";
import { Strip } from "./strip.ts";

export const el = {
  home: byId("home", HTMLAnchorElement),
  search: byId("search", HTMLFormElement),
  q: byId("q", HTMLInputElement),
  fresh: byId("fresh", HTMLSpanElement),
  suggest: byId("suggest", HTMLDivElement),
  save: byId("save", HTMLButtonElement),
  theme: byId("theme", HTMLButtonElement),
  hero: byId("hero", HTMLElement),
  back: byId("back", HTMLButtonElement),
  title: byId("title", HTMLHeadingElement),
  extent: byId("extent", HTMLParagraphElement),
  translated: byId("translated", HTMLParagraphElement),
  replay: byId("replay", HTMLButtonElement),
  read: byId("read", HTMLButtonElement),
  readOne: byId("read-one", HTMLAnchorElement),
  keep: byId("keep", HTMLButtonElement),
  advice: byId("advice", HTMLDivElement),
  statusLine: byId("status-line", HTMLParagraphElement),
  status: byId("status", HTMLSpanElement),
  summary: byId("summary", HTMLParagraphElement),
  about: byId("about", HTMLButtonElement),
  aboutText: byId("about-text", HTMLDivElement),
  refresh: byId("refresh", HTMLButtonElement),
  follow: byId("follow", HTMLButtonElement),
  newArticles: byId("new-articles", HTMLButtonElement),
  stories: byId("stories", HTMLElement),
  rank: byId("rank", HTMLFieldSetElement),
  timespan: byId("timespan", HTMLSelectElement),
  country: byId("country", HTMLSelectElement),
  language: byId("language", HTMLSelectElement),
  englishRow: byId("english-row", HTMLLabelElement),
  english: byId("english", HTMLInputElement),
  translating: byId("translating", HTMLSpanElement),
  clear: byId("clear", HTMLButtonElement),
  all: byId("all", HTMLButtonElement),
  previous: byId("previous", HTMLButtonElement),
  next: byId("next", HTMLButtonElement),
  progress: byId("progress", HTMLDivElement),
};

const TOPICS = ["climate change", "election", "earthquake", "economy", "technology", "football"];
const RANKS: Record<State["view"], [Rank, string][]> = {
  home: [["covered", "Widest reach"], ["rising", "Rising"], ["newest", "Newest"], ["saved", "Saved"]],
  search: [["covered", "Most covered"], ["rising", "Rising"], ["newest", "Newest"], ["relevance", "Best match"]],
};

/** What people can do from inside the rendered parts. */
export interface Actions {
  selectCountry: (country: string | null) => void;
  searchOnlyCountry: () => void;
  pick: (key: string | null) => void;
  setRank: (rank: Rank) => void;
  setPanel: (tab: PanelTab | null) => void;
  clearFilters: () => void;
  search: (query: Partial<State["query"]>) => void;
  seek: (time: number | null) => void;
  toggle: () => void;
  swap: (article: Article) => void;
  retry: () => void;
}

/** Draws the state on the page. */
export class PageView {
  readonly globe: Globe;
  readonly strip: Strip;
  moment: Moment;
  private readonly dock: Dock;
  private readonly panel: Panel;
  private readonly state: State;
  private readonly saved: SavedSearches;
  private readonly actions: Actions;

  constructor(state: State, saved: SavedSearches, actions: Actions) {
    this.state = state;
    this.saved = saved;
    this.actions = actions;
    this.moment = look(state);
    this.globe = new Globe(byId("globe", HTMLCanvasElement), byId("stage", HTMLDivElement), actions.selectCountry, (free) => {
      el.follow.hidden = !free;
    });
    this.strip = new Strip(byId("strip", HTMLDivElement), actions.pick);
    this.dock = new Dock(byId("dock", HTMLElement), { toggle: actions.toggle, latest: () => actions.seek(null), seek: actions.seek });
    this.panel = new Panel(byId("panel", HTMLElement), {
      close: () => actions.setPanel(null),
      tab: actions.setPanel,
      pick: actions.pick,
      country: actions.selectCountry,
      swap: actions.swap,
    });
  }

  render(): void {
    const { state } = this;
    const home = state.view === "home";
    const moment = look(state);
    this.moment = moment;

    document.title = home ? "GDELT tracker" : `${state.query.q} | GDELT tracker`;
    if (document.activeElement !== el.q) el.q.value = home ? "" : state.query.q;
    document.body.classList.toggle("is-loading", state.loading);
    document.body.classList.toggle("has-panel", state.panel !== null);
    document.body.setAttribute("aria-busy", String(state.loading));
    el.progress.hidden = !state.loading && !state.adding;
    el.refresh.disabled = state.loading;

    this.renderTime();
    this.strip.update({
      moment,
      rank: state.rank,
      title: (article) => headline(state, article).title,
      charted: (articles) => articles.filter(passes(state, "time")),
    });
    this.panel.update(state, moment);
    this.renderControls();
    this.renderSaved();
    this.renderHero();
    this.renderStatus();
  }

  /** The globe and the chart of what is on show: one story, or everything found. */
  private renderTime(): void {
    const { state, moment } = this;
    const { focus, ranked, now, period } = moment;
    const shown = focus ? everywhere(focus, state) : ranked.flatMap((s) => s.story.articles).filter(passes(state, "country"));
    this.globe.update({
      places: toPlaces(shown).places,
      now,
      country: state.country,
      playing: state.playing !== null,
      when: (time) => formatMoment(time, period.to),
    });
    const charted = (focus ? focus.story.articles : candidates(state).flatMap((s) => s.articles)).filter(passes(state, "time"));
    this.dock.update(state, charted, period, now);
  }

  private renderControls(): void {
    const { state, moment } = this;
    const home = state.view === "home";
    const ranks = RANKS[state.view];
    if (el.rank.dataset.view !== state.view) {
      el.rank.dataset.view = state.view;
      el.rank.querySelectorAll("label").forEach((label) => label.remove());
      for (const [value, label] of ranks) {
        const input = h("input", { type: "radio", name: "rank", value });
        input.addEventListener("change", () => this.actions.setRank(value));
        el.rank.append(h("label", null, input, h("span", null, label)));
      }
    }
    for (const input of el.rank.querySelectorAll("input")) input.checked = input.value === state.rank;
    el.timespan.hidden = home;
    el.timespan.value = state.query.timespan;

    const everything = candidates(state).flatMap((s) => s.articles);
    // Outlets, as on the globe.
    const { places } = toPlaces(everything.filter(passes(state, "country")));
    options(el.country, "Everywhere", places.map((p) => [p.name, p.outlets]), state.country);
    options(el.language, "Any language", countBy(everything.filter(passes(state, "language")), "language"), state.language);
    el.language.hidden = !state.language && el.language.options.length < 3;
    el.englishRow.hidden = !state.data?.translates || !hasForeign(state.data.articles);
    el.english.checked = state.english;
    el.translating.textContent = state.translating ? "translating…" : "";
    el.clear.hidden = !state.country && !state.language;

    const count = moment.ranked.length;
    el.all.querySelector("span")!.textContent = count === 1 ? "1 story" : `All ${count.toLocaleString()} stories`;
    el.all.hidden = el.previous.hidden = el.next.hidden = count === 0;
    el.previous.disabled = el.next.disabled = count < 2;
    el.all.title = "List the stories";
    el.all.setAttribute("aria-expanded", String(state.panel === "stories"));
  }

  renderSaved(): void {
    const { state } = this;
    const list = this.saved.all();
    const isSaved = state.view === "search" && this.saved.find(state.query) !== undefined;
    el.save.hidden = state.view === "home";
    setIcon(el.save, "star", isSaved ? "Remove from saved searches" : "Save this search");
    el.save.setAttribute("aria-pressed", String(isSaved));

    const fresh = list.reduce((sum, s) => sum + (s.fresh ?? 0), 0);
    el.fresh.hidden = state.view !== "home" || fresh === 0;
    el.fresh.textContent = `${fresh.toLocaleString()} new`;
    el.fresh.title = "New articles in your saved searches";

    const link = (text: string, query: State["query"], count: number | null): HTMLElement => {
      const button = h("button", { type: "button", className: "suggestion" }, h("span", null, text), count ? h("b", null, `${count} new`) : null);
      button.addEventListener("click", () => this.actions.search(query));
      return button;
    };
    const topics = TOPICS.filter((t) => !list.some((s) => s.query.q === t)).map((q) => link(q, { q, timespan: "24h", country: null }, null));
    const kept = list.map(({ query, fresh }) =>
      link([query.q, query.country?.name, query.timespan === "24h" ? null : TIMESPANS[query.timespan].description].filter(Boolean).join(", "), query, fresh),
    );
    // Rebuilding under the pointer or the focus would lose a click.
    const signature = [...kept, ...topics].map((b) => b.textContent).join("|");
    if (el.suggest.dataset.for === signature) return;
    el.suggest.dataset.for = signature;
    el.suggest.replaceChildren(
      ...(kept.length > 0 ? [h("h3", null, "Saved searches"), ...kept] : []),
      h("h3", null, "Topics to try"),
      h("div", { className: "topics" }, ...topics),
    );
  }

  private renderHero(): void {
    const { state, moment, actions } = this;
    const { focus, ranked, period } = moment;
    const { data } = state;
    const notice = this.notice();
    const story = notice ? null : focus;
    const seen = focus ? focus.seen : byTime(ranked);
    const lead = story?.story.lead;

    let title = notice?.title ?? "";
    if (!notice) title = lead ? headline(state, lead).title : state.query.q;
    if (el.title.textContent !== title) {
      el.title.textContent = title;
      el.title.dataset.size = title.length > 80 ? "s" : title.length > 50 ? "m" : "l";
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        el.title.animate([{ opacity: 0, transform: "translateY(22px)" }, {}], { duration: 450, easing: "cubic-bezier(.2,.9,.3,1)" });
      }
    }
    el.advice.replaceChildren(...(notice ? [h("p", null, notice.advice), h("div", { className: "actions" }, ...notice.buttons)] : []));

    const found = state.stories.length > 0;
    el.back.hidden = notice !== null || state.view === "home" || !focus || !found;
    const back = `All results for ${state.query.q}`;
    el.back.querySelector("span")!.textContent = back;

    for (const element of [el.extent, el.replay, el.read, el.readOne, el.keep]) element.hidden = notice !== null;
    el.translated.hidden = true;
    if (notice) return;

    const { outlets, where } = extent(seen);
    const [count, rest] = [el.extent.querySelector("b"), el.extent.querySelector("span")] as [HTMLElement, HTMLElement];
    const all = focus ? focus.story.articles : (data?.articles ?? []);
    const first = all.findLast((a) => a.seenAt !== null)?.seenAt;
    if (seen.length === 0) {
      count.textContent = "Not reported yet";
      rest.textContent = `${state.country ? `in ${state.country} ` : ""}at ${formatMoment(moment.now, period.to)}`;
    } else {
      count.textContent = plural(outlets, "outlet");
      rest.textContent = `${where}${focus && first ? `, first seen ${formatMoment(first, period.to)}` : ""}`;
    }

    const single = focus !== null && focus.story.articles.length === 1;
    el.replay.hidden = all.length < 2;
    el.read.hidden = single;
    el.readOne.hidden = !single;
    if (single && lead) el.readOne.href = lead.url;
    el.keep.hidden = !story;
    if (story) {
      const kept = sameStory(state.kept, story.story) !== undefined;
      setIcon(el.keep, "star", kept ? "Remove from saved stories" : "Save this story");
      el.keep.setAttribute("aria-pressed", String(kept));
    }
    if (lead && lead.language !== "English" && (state.translations.has(lead.url) && state.english)) {
      const { translated } = headline(state, lead);
      el.translated.hidden = false;
      const [note, swap] = [el.translated.querySelector("span"), el.translated.querySelector("button")] as [HTMLElement, HTMLButtonElement];
      note.textContent = translated ? `Translated from ${lead.language}.` : `In ${lead.language}.`;
      swap.textContent = translated ? "See original" : "See translation";
      swap.onclick = () => actions.swap(lead);
    }
  }

  private renderStatus(): void {
    const { state, moment } = this;
    const { data } = state;
    el.about.hidden = !data || data.articles.length === 0;
    el.refresh.hidden = !data;
    const summary: string[] = [];
    const parts: string[] = [];
    if (!data) {
      if (state.loading && state.view === "search") parts.push("GDELT can take up to a minute when it is busy.");
    } else {
      const articles = moment.ranked.reduce((sum, s) => sum + s.seen.length, 0);
      if (data.sample) parts.push("Recorded articles about earthquakes, not live news.");
      if (data.stale) parts.push("GDELT is not answering, so this is an earlier result.");
      if (articles > 0) {
        summary.push(`${plural(moment.ranked.length, "story", "stories")}, ${plural(articles, "article")}`);
        parts.push(`${summary[0]}, updated ${formatAge(data.fetchedAt, Date.now()).toLowerCase()}.`);
      }
      if (state.adding) parts.push("Checking GDELT for more…");
      else if (state.failure) {
        const how = state.failure.code === "upstream_busy" ? "busy" : "not answering";
        parts.push(`GDELT's full search is ${how}${state.retrying ? ", so this page will try it again" : ""}.`);
      }
    }
    el.status.replaceChildren(parts.join(" "));
    if (state.view === "search" && state.country && !state.query.country && data?.capped) {
      const more = h("button", { type: "button", className: "link" }, `Search for more from ${state.country}`);
      more.addEventListener("click", this.actions.searchOnlyCountry);
      el.status.append(" ", more);
    }
    el.status.classList.toggle("is-warning", data !== null && (data.stale || data.sample));
    // Announced when results change, not at every step of a replay.
    if (!state.playing && el.summary.textContent !== (summary[0] ?? "")) el.summary.textContent = summary[0] ?? "";
    el.aboutText.replaceChildren(...completeness(state).map((text) => h("p", null, text)));
  }

  /** What to say in place of a story: that it is loading, that something failed, or that nothing was found. */
  private notice(): { title: string; advice: string; buttons: (HTMLElement | string)[] } | null {
    const { state, actions, moment } = this;
    const { data } = state;
    const button = (label: string, act: () => void, main = false): HTMLElement => {
      const element = h("button", { type: "button", className: main ? "solid" : "glass" }, label);
      element.addEventListener("click", act);
      return element;
    };
    const say = (title: string, advice: string, ...buttons: (HTMLElement | null)[]) => ({ title, advice, buttons: buttons.filter((b) => b !== null) });

    if (moment.focus || moment.ranked.length > 0) return null;
    if (state.rank === "saved") {
      if (state.kept.length === 0) return say("No saved stories yet", "Use the star beside a story to keep it here.", button("See the top stories", () => actions.setRank("covered"), true));
    } else if (!data) {
      if (state.failure) {
        const { title, advice } = explain(state.failure, state.retrying);
        return say(title, advice, state.failure.code === "bad_request" ? null : button(state.retrying ? "Try now" : "Try again", actions.retry, true));
      }
      return say(state.view === "home" ? "Finding the top stories" : `Searching for ${state.query.q}`, state.adding ? "No headline matches so far. GDELT is now checking the full text of articles, which can take a minute." : "");
    }
    if (candidates(state).length > 0) {
      if (state.at !== null) return say("Nothing reported yet", `At ${formatMoment(state.at, moment.period.to)}, none of these stories had been seen.`, button("Jump to latest", () => actions.seek(null), true));
      if (state.rank === "rising" && !state.country && !state.language) return say("Nothing is rising right now", "No story has gained outlets lately.", button("See the most covered", () => actions.setRank("covered"), true));
      return say(
        "Nothing here matches these filters",
        "Clear them to see the rest.",
        button("Clear filters", actions.clearFilters, true),
        state.view === "search" && state.country && !state.query.country ? button(`Search only ${state.country}`, actions.searchOnlyCountry) : null,
      );
    }
    if (state.loading) return say(`Searching for ${state.query.q}`, "");
    if (state.view === "home") {
      return say("Search for a topic to begin", "This server does not keep the articles needed to work out the top stories.");
    }
    const { q, country, timespan } = state.query;
    if (data?.sample) {
      return say(
        `Nothing about ${q} in the sample data`,
        "This copy holds only recorded articles about earthquakes, and does not contact GDELT. Searches for other topics need the live version.",
        button("Show the earthquake articles", () => actions.search({ q: "earthquake", timespan: "7d" }), true),
      );
    }
    return say(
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
    lines.push("So far these match in the headline or summary. GDELT's own search also reads the full text of articles. It is slower, and what it finds is added here by itself.");
  } else {
    lines.push("These come from GDELT's search of full articles, and from headlines and summaries.");
  }
  if (data.capped) lines.push("There were more articles than are shown here. A shorter period or a single country shows more of them.");
  if (data.coveredFrom !== null) lines.push(`Coverage is incomplete before ${new Date(data.coveredFrom).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}. The time chart marks this period.`);
  return lines;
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
  // Rebuilding a menu closes it, so leave it alone if nothing changed.
  const signature = entries.join("|");
  if (select.dataset.for === signature) {
    select.value = selected ?? "";
    return;
  }
  select.dataset.for = signature;
  select.replaceChildren(
    h("option", { value: "" }, all),
    ...entries.map(([name, count]) => h("option", { value: name }, `${name} (${count})`)),
  );
  select.value = selected ?? "";
}

export function setIcon(button: HTMLButtonElement, name: IconName, label: string): void {
  if (button.getAttribute("aria-label") === label) return;
  button.replaceChildren(icon(name));
  button.setAttribute("aria-label", label);
  button.title = label;
}

export const prefersEnglish = (): boolean => storage.get("english") !== "0";
