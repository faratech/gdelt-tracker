import { filterLabel } from "../shared/search.ts";
import { idOf } from "../shared/links.ts";
import type { Story } from "../shared/stories.ts";
import { isSection, SECTIONS } from "../shared/sections.ts";
import { ageBand, formatAge, TIMESPANS } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import { addressOf } from "./address.ts";
import type { Failure } from "./api.ts";
import { Dock, formatMoment } from "./dock.ts";
import { byId, h, plural, storage } from "./dom.ts";
import { Globe } from "./globe.ts";
import { icon, type IconName } from "./icons.ts";
import { StoryList } from "./list.ts";
import { hasForeign } from "./loader.ts";
import { age, siteName } from "./parts.ts";
import { toPlaces } from "../shared/places.ts";
import type { Saved, SavedSearches } from "./saved.ts";
import { coverageId, asked, candidates, countBy, everywhere, extent, headline, isSaved, look, passes, visibleStory, type Moment, type Rank, type Standing, type State, type Tab } from "./state.ts";
import { LiveUpdates } from "./updates.ts";
import { StoryPage } from "./story.ts";

export const el = {
  queryInfo: byId("query-info", HTMLButtonElement),
  groupRow: byId("group-row", HTMLLabelElement),
  group: byId("group-languages", HTMLInputElement),
  readingList: byId("reading-list", HTMLElement),
  search: byId("search", HTMLFormElement),
  q: byId("q", HTMLInputElement),
  fresh: byId("fresh", HTMLSpanElement),
  suggest: byId("suggest", HTMLDivElement),
  save: byId("save", HTMLButtonElement),
  digest: byId("digest", HTMLButtonElement),
  sortMobile: byId("sort-mobile", HTMLSelectElement),
  theme: byId("theme", HTMLButtonElement),
  tabs: byId("tabs", HTMLElement),
  main: byId("main", HTMLElement),
  listPage: byId("list-page", HTMLDivElement),
  story: byId("story", HTMLElement),
  side: byId("side", HTMLElement),
  title: byId("title", HTMLHeadingElement),
  notice: byId("notice", HTMLDivElement),
  home: byId("home", HTMLAnchorElement),
  pictures: byId("pictures", HTMLInputElement),
  missing: byId("missing", HTMLParagraphElement),
  statusLine: byId("status-line", HTMLParagraphElement),
  status: byId("status", HTMLSpanElement),
  summary: byId("summary", HTMLParagraphElement),
  about: byId("about", HTMLButtonElement),
  aboutText: byId("about-text", HTMLDivElement),
  refresh: byId("refresh", HTMLButtonElement),
  newArticles: byId("new-articles", HTMLButtonElement),
  filters: byId("filters", HTMLDivElement),
  rank: byId("rank", HTMLFieldSetElement),
  timespan: byId("timespan", HTMLSelectElement),
  country: byId("country", HTMLSelectElement),
  language: byId("language", HTMLSelectElement),
  englishRow: byId("english-row", HTMLLabelElement),
  english: byId("english", HTMLInputElement),
  translating: byId("translating", HTMLSpanElement),
  hideRead: byId("hide-read", HTMLInputElement),
  clear: byId("clear", HTMLButtonElement),
  shown: byId("shown", HTMLHeadingElement),
  extent: byId("extent", HTMLParagraphElement),
  replay: byId("replay", HTMLButtonElement),
  readShown: byId("read-shown", HTMLButtonElement),
  previous: byId("previous", HTMLButtonElement),
  next: byId("next", HTMLButtonElement),
  follow: byId("follow", HTMLButtonElement),
  expand: byId("expand", HTMLButtonElement),
  openGlobe: byId("open-globe", HTMLButtonElement),
  places: byId("places", HTMLElement),
  progress: byId("progress", HTMLDivElement),
};

const TOPICS = ["climate change", "election", "earthquake", "economy", "artificial intelligence", "football"];
const RANKS: Record<State["view"], [Rank, string][]> = {
  home: [["top", "Top now"], ["covered", "Widest coverage"], ["rising", "Rising"], ["newest", "Newest"]],
  search: [["covered", "Most covered"], ["rising", "Rising"], ["newest", "Newest"], ["relevance", "Best match"]],
};
const TABS: [Tab, string][] = [["top", "Top stories"], ...(Object.entries(SECTIONS) as [Tab, string][]), ["saved", "Saved"]];
/** Countries listed under the globe. The menu above the stories has them all. */
const PLACES = 6;

/** What people can do from inside the rendered parts. */
export interface Actions {
  selectCountry: (country: string | null) => void;
  searchOnlyCountry: () => void;
  setRank: (rank: Rank) => void;
  clearFilters: () => void;
  showRead: () => void;
  search: (query: Partial<State["query"]>) => void;
  goTo: (tab: Tab) => void;
  seek: (time: number | null) => void;
  toggle: () => void;
  replay: () => void;
  swap: (article: Article) => void;
  keep: (story: Story) => void;
  hover: (key: string | null) => void;
  back: () => void;
  step: (by: 1 | -1) => void;
  prefers: (article: Article) => boolean;
  retry: () => void;
}

/** Draws the state on the page. */
export class PageView {
  readonly globe: Globe;
  readonly list: StoryList;
  readonly updates: LiveUpdates;
  moment: Moment;
  private readonly page: StoryPage;
  private readonly dock: Dock;
  private readonly state: State;
  private readonly saved: SavedSearches;
  private readonly actions: Actions;
  private readonly topics = h("section", { className: "topics" });

  constructor(state: State, saved: SavedSearches, actions: Actions) {
    this.state = state;
    this.saved = saved;
    this.actions = actions;
    this.moment = look(state);
    this.updates = new LiveUpdates(state);
    this.globe = new Globe(byId("globe", HTMLCanvasElement), byId("stage", HTMLDivElement), actions.selectCountry, (free) => {
      el.follow.hidden = !free;
    });
    const sphere = byId("sphere", HTMLButtonElement);
    const flat = byId("flat", HTMLButtonElement);
    const project = (map: boolean) => {
      this.globe.project(map);
      sphere.setAttribute("aria-pressed", String(!map));
      flat.setAttribute("aria-pressed", String(map));
      const name = map ? "map" : "globe";
      setIcon(el.expand, state.globe ? "close" : "expand", state.globe ? `Close the ${name}` : `Show the ${name} in full`);
      storage.set("projection", map ? "map" : "globe");
    };
    sphere.addEventListener("click", () => project(false));
    flat.addEventListener("click", () => project(true));
    project(storage.get("projection") === "map");
    const keep = ({ story }: Standing): void => actions.keep(story);
    this.list = new StoryList(byId("list", HTMLOListElement), { hover: actions.hover, keep, prefers: actions.prefers });
    this.page = new StoryPage(el.story, { back: actions.back, step: actions.step, replay: actions.replay, keep, swap: actions.swap, prefers: actions.prefers, country: actions.selectCountry });
    this.dock = new Dock(byId("dock", HTMLElement), { toggle: actions.toggle, latest: () => actions.seek(null), seek: actions.seek });
  }

  render(): void {
    const { state } = this;
    const home = state.view === "home";
    const moment = look(state);
    this.moment = moment;
    const reading = state.reading && moment.focus !== null;

    const place = home ? "" : `${state.query.q} | `;
    document.title = `${reading && moment.focus ? `${headline(state, visibleStory(moment.focus).lead).title} | ` : place}${el.home.textContent}`;
    if (document.activeElement !== el.q) el.q.value = home ? "" : state.query.q;
    document.body.classList.toggle("globe-full", state.globe);
    document.body.classList.toggle("no-pictures", !state.pictures);
    document.body.classList.toggle("home-feed", home && !reading);
    document.body.setAttribute("aria-busy", String(state.loading));
    el.progress.hidden = !state.loading && !state.adding;
    el.refresh.disabled = state.loading;
    el.main.inert = state.globe;

    this.renderTabs();
    el.listPage.hidden = reading;
    el.story.hidden = !reading;
    el.readingList.hidden = !reading || moment.ranked.length < 2;
    if (!reading || matchMedia("(max-width: 900px)").matches) this.renderControls();
    if (reading) {
      this.page.update(state, moment);
      if (!el.readingList.hidden) this.renderReadingList();
    }
    else {
      this.renderHeading();
      this.renderNotice();
      this.renderTopics();
      this.list.update(state, moment, home && state.tab === "top" && !state.country && state.at === null ? this.topics : null);
    }
    this.updates.render();
    this.renderStatus();
    this.renderSaved();
    this.renderSide(moment);
  }

  /** The globe, the countries and the chart, for one story or for all that are listed. */
  renderSide(moment = look(this.state)): void {
    const { state } = this;
    this.moment = moment;
    const { focus, shown, ranked, now, period } = moment;
    const story = shown ?? null;
    const articles = story ? everywhere(story, state) : ranked.flatMap((s) => s.story.articles).filter(passes(state, "country"));
    const { places } = toPlaces(articles);
    this.globe.zooms = state.globe;
    this.globe.update({ places, now, country: state.country, playing: state.playing !== null, when: (time) => formatMoment(time, period.to) });
    const charted = (story ? story.story.articles : candidates(state).flatMap((s) => s.articles)).filter(passes(state, "time"));
    this.dock.update(state, charted, period, now);

    el.shown.textContent = story ? headline(state, visibleStory(story).lead).title : state.globe ? this.heading() : "Global coverage";
    el.shown.classList.toggle("story-shown", !!story);
    el.shown.dir = "auto";
    const { outlets, where } = extent(story ? story.seen : ranked.flatMap((s) => s.seen));
    el.extent.textContent = outlets === 0 ? (state.data ? "No reports" : "") : `${plural(outlets, "outlet")} ${where}`;
    el.replay.hidden = articles.length < 2;
    el.readShown.hidden = !focus;
    el.previous.disabled = el.next.disabled = ranked.length < 2;
    const projection = byId("flat", HTMLButtonElement).getAttribute("aria-pressed") === "true" ? "map" : "globe";
    setIcon(el.expand, state.globe ? "close" : "expand", state.globe ? `Close the ${projection}` : `Show the ${projection} in full`);

    const listed = places.slice(0, PLACES);
    const most = listed[0]?.outlets ?? 1;
    // The chosen country stays in sight, wherever it ranks.
    const chosen = places.find((p) => p.name === state.country);
    if (chosen && !listed.includes(chosen)) listed.splice(-1, 1, chosen);
    const signature = JSON.stringify([listed.map((p) => [p.name, p.outlets, ageBand(p.newest, now)]), state.country]);
    if (el.places.dataset.for === signature) return;
    el.places.dataset.for = signature;
    el.places.replaceChildren(
      ...listed.map((p) => {
        const fill = h("span", { className: `fill age-${ageBand(p.newest, now)}` });
        fill.style.width = `${(100 * p.outlets) / most}%`;
        const button = h("button", { type: "button", className: "place", title: `${plural(p.outlets, "outlet")}, ${plural(p.reports, "report")}` }, h("span", { className: "place-name" }, p.name), h("span", { className: "bar" }, fill), h("b", null, p.outlets.toLocaleString()));
        button.setAttribute("aria-pressed", String(state.country === p.name));
        button.addEventListener("click", () => this.actions.selectCountry(p.name));
        return button;
      }),
    );
  }

  private heading(): string {
    const { state } = this;
    return state.view === "search" ? state.query.q : (TABS.find(([tab]) => tab === state.tab)?.[1] ?? "");
  }

  private renderTabs(): void {
    const { state } = this;
    const current = state.view === "home" ? state.tab : null;
    if (el.tabs.childElementCount === 0) {
      for (const [tab, label] of TABS) {
        const link = h("a", { href: addressOf({ ...state, view: "home", tab, country: null }) }, label);
        link.dataset.go = "";
        link.dataset.tab = tab;
        el.tabs.append(link);
      }
    }
    const desk = el.tabs.querySelector("#news-desk");
    if (state.newsDesk && !desk) el.tabs.firstElementChild?.after(h("a", { id: "news-desk", href: "/reports" }, "News desk"));
    if (!state.newsDesk) desk?.remove();
    for (const link of el.tabs.querySelectorAll<HTMLAnchorElement>("a[data-tab]")) {
      const here = link.dataset.tab === current;
      if (here === (link.getAttribute("aria-current") === "page")) continue;
      if (here) {
        link.setAttribute("aria-current", "page");
        // On a phone the row of sections is wider than the screen.
        el.tabs.scrollTo({ left: link.offsetLeft - (el.tabs.clientWidth - link.offsetWidth) / 2 });
      } else link.removeAttribute("aria-current");
    }
  }

  /** Keep neighbouring stories in reach on larger displays. */
  private renderReadingList(): void {
    const { state, moment } = this;
    const selected = moment.focus?.story.key;
    const at = moment.ranked.findIndex((s) => s.story.key === selected);
    const start = Math.max(0, Math.min(at - 3, moment.ranked.length - 12));
    const shown = moment.ranked.slice(start, start + 12).map(visibleStory);
    const signature = JSON.stringify([selected, state.country, state.query, shown.map((story) => [story.key, headline(state, story.lead).title])]);
    if (el.readingList.dataset.for === signature) return;
    el.readingList.dataset.for = signature;
    const rows = shown.map((story) => {
      const link = h("a", { dir: "auto", href: addressOf(state, { story: coverageId(state, story.key), title: story.lead.title }) }, headline(state, story.lead).title);
      link.dataset.go = link.dataset.replace = "";
      if (story.key === selected) link.setAttribute("aria-current", "true");
      return link;
    });
    el.readingList.replaceChildren(h("h2", null, this.heading()), ...rows);
    const selectedRow = rows[at - start];
    el.readingList.scrollTop = selectedRow && selectedRow.offsetTop + selectedRow.offsetHeight > el.readingList.clientHeight
      ? (rows[Math.max(0, at - start - 1)]?.offsetTop ?? 0) : 0;
  }

  private renderHeading(): void {
    const { state } = this;
    el.title.textContent = this.heading();
    el.digest.hidden = !(state.aiLocal || state.aiRouter) || isSaved(state) || this.moment.listed.length < 2;
    const today = document.getElementById("today");
    if (today instanceof HTMLTimeElement) {
      const date = new Date(this.moment.now);
      const key = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
      if (today.dateTime !== key) {
        today.dateTime = key;
        const formatted = (length: "long" | "short") => date.toLocaleDateString("en", { weekday: length, month: length, day: "numeric" });
        today.replaceChildren(h("span", { className: "full-date" }, formatted("long")), h("span", { className: "short-date" }, formatted("short")));
        today.parentElement!.title = "Browse news by date";
      }
    }
    const archive = document.querySelector<HTMLAnchorElement>("#article-search");
    if (archive) {
      archive.hidden = !state.newsDesk || state.view !== "search" || !state.query.q;
      if (!archive.hidden) archive.href = "/reports?" + new URLSearchParams({ q: state.query.q });
    }
    const filter = state.view === "search" ? filterLabel(state.query) : "";
    el.queryInfo.hidden = !filter;
    if (filter) el.queryInfo.textContent = `${filter} · Edit search`;
    const known = state.view === "search" && this.saved.find(asked(state)) !== undefined;
    el.save.hidden = state.view === "home";
    el.save.disabled = !!state.invalidFilters;
    const label = known ? "On watchlist" : "Add to watchlist";
    if (el.save.textContent !== label) el.save.replaceChildren(icon("star"), label);
    el.save.setAttribute("aria-pressed", String(known));
    el.missing.hidden = state.wanted === null || state.loading || state.adding || state.paging || state.data === null;
  }

  private renderNotice(): void {
    const notice = this.notice();
    el.notice.hidden = notice === null;
    if (!notice) return el.notice.replaceChildren();
    const signature = JSON.stringify([notice.title, notice.advice]);
    if (el.notice.dataset.for === signature && el.notice.childElementCount > 0) return;
    el.notice.dataset.for = signature;
    el.notice.replaceChildren(h("h3", null, notice.title), notice.advice ? h("p", null, notice.advice) : "", notice.buttons.length > 0 ? h("div", { className: "actions" }, ...notice.buttons) : "");
  }

  /** The newest stories of the searches someone saved, or how to begin. */
  private renderTopics(): void {
    const { state } = this;
    const saved = this.saved.onHome();
    const now = Date.now();
    const signature = JSON.stringify(saved.map((s) => [s.query.q, s.query.timespan, filterLabel(s.query), s.query.country?.name, s.fresh,
      s.topic?.stories.map((t) => [t.articles[0]?.url, t.articles[0]?.title, t.outlets, Math.floor((now - t.newest) / 60_000)])]));
    if (this.topics.dataset.for === signature) return;
    this.topics.dataset.for = signature;
    if (saved.length === 0) {
      const chips = TOPICS.map((q) => {
        const link = h("a", { className: "chip", href: addressOf({ ...state, view: "search", country: null }, { query: { q, timespan: "24h", country: null } }) }, q);
        link.dataset.go = "";
        return link;
      });
      this.topics.replaceChildren(h("h3", null, "Your topics"), h("p", null, "Search for anything and save it. Its newest stories then appear here."), h("div", { className: "chips" }, ...chips));
      return;
    }
    this.topics.replaceChildren(h("h3", null, "Your topics"), h("div", { className: "topic-columns" }, ...saved.map((s) => this.topic(s, now))));
  }

  private topic({ query, fresh, topic }: Saved, now: number): HTMLElement {
    const place = { ...this.state, view: "search" as const, query: { ...query, country: null }, country: query.country?.name ?? null };
    const go = (href: string, className: string, text: string): HTMLAnchorElement => {
      const link = h("a", { href, className, dir: "auto" }, text);
      link.dataset.go = "";
      return link;
    };
    const stories = topic?.stories ?? [];
    return h(
      "section",
      { className: "topic" },
      h("h4", null, go(addressOf(place), "topic-link", [query.q, query.country?.name, filterLabel(query)].filter(Boolean).join(", ")), fresh && !query.range ? h("span", { className: "count" }, `${fresh.toLocaleString()} new`) : null),
      topic && stories.length === 0 ? h("p", { className: "quiet-note" }, query.range ? "Nothing in these dates." : `Nothing in the ${TIMESPANS[query.timespan].description}.`) : null,
      h("ul", null, ...stories.map(({ articles, outlets, newest }) => {
        const [lead] = articles;
        return lead ? h("li", null, go(addressOf(place, { story: idOf(lead.url) }), "topic-story", lead.title), h("p", { className: "meta" }, age(newest, now), h("span", null, outlets === 1 ? siteName(lead.domain) : plural(outlets, "outlet")))) : null;
      })),
    );
  }

  private renderControls(): void {
    const { state } = this;
    const home = state.view === "home";
    const ranks = RANKS[state.view];
    if (el.rank.dataset.view !== state.view) {
      const filters = byId("filters", HTMLDivElement);
      if (storage.get("filters-open") === null && filters.parentElement?.id === "filter-slot") {
        filters.hidden = home;
        byId("filters-toggle", HTMLButtonElement).setAttribute("aria-expanded", String(!home));
      }
      el.rank.dataset.view = state.view;
      el.sortMobile.replaceChildren(...ranks.map(([value, label]) => h("option", { value }, label)));
      el.sortMobile.onchange = () => this.actions.setRank(el.sortMobile.value as Rank);
      el.rank.querySelectorAll("label").forEach((label) => label.remove());
      for (const [value, label] of ranks) {
        const input = h("input", { type: "radio", name: "rank", value });
        input.addEventListener("change", () => this.actions.setRank(value));
        el.rank.append(h("label", null, input, h("span", null, label)));
      }
    }
    el.sortMobile.value = state.rank;
    for (const input of el.rank.querySelectorAll("input")) input.checked = input.value === state.rank;
    el.timespan.hidden = home || !!state.query.range;
    el.timespan.value = state.query.timespan;

    const everything = candidates(state).flatMap((s) => s.articles);
    // Outlets, as on the globe.
    const { places } = toPlaces(everything.filter(passes(state, "country")));
    options(el.country, "Everywhere", places.map((p) => [p.name, p.outlets]), state.country);
    options(el.language, "Any language", countBy(everything.filter(passes(state, "language")), "language"), state.language);
    el.language.hidden = !state.language && el.language.options.length < 3;
    el.englishRow.hidden = !state.data?.translates || !hasForeign(state.data.articles);
    el.english.checked = state.english;
    el.groupRow.hidden = el.englishRow.hidden || !state.english;
    el.group.checked = state.groupLanguages;
    el.translating.textContent = state.translating ? "translating…" : "";
    el.clear.hidden = !state.country && !state.language && !state.window;

    el.hideRead.checked = state.hideRead;
    el.pictures.checked = state.pictures;
    el.rank.hidden = isSaved(state);
  }

  renderSaved(): void {
    const { state } = this;
    const list = this.saved.all();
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
      link([query.q, query.country?.name, filterLabel(query), query.range || query.timespan === "24h" ? null : TIMESPANS[query.timespan].description].filter(Boolean).join(", "), query, fresh),
    );
    // Rebuilding under the pointer or the focus would lose a click.
    const signature = [...kept, ...topics].map((b) => b.textContent).join("|");
    if (el.suggest.dataset.for === signature) return;
    el.suggest.dataset.for = signature;
    el.suggest.replaceChildren(
      ...(kept.length > 0 ? [h("h3", null, "Saved searches"), ...kept] : []),
      h("h3", null, "Topics to try"),
      h("div", { className: "chips" }, ...topics),
    );
  }

  private renderStatus(): void {
    const { state, moment } = this;
    const { data } = state;
    const title = state.view === "home" && !isSaved(state) ? "How stories are ranked" : "How complete is this?";
    el.about.setAttribute("aria-label", title);
    el.about.title = title;
    byId("about-title", HTMLHeadingElement).textContent = title;
    el.about.hidden = !data || data.articles.length === 0;
    el.refresh.hidden = !data;
    const summary: string[] = [];
    const parts: string[] = [];
    if (!data) {
      if (state.loading && state.view === "search") parts.push("Looking for articles…");
    } else {
      const articles = moment.listed.reduce((sum, s) => sum + s.seen.length, 0);
      if (data.sample) parts.push("Recorded articles · Sample data.");
      if (data.stale) parts.push("GDELT is not answering, so this is an earlier result.");
      if (articles > 0) {
        summary.push(`${plural(moment.listed.length, "story", "stories")}, ${plural(articles, "article")}`);
        parts.push(`${summary[0]}, updated ${formatAge(data.fetchedAt, Date.now()).toLowerCase()}.`);
      }
      if (data.archiveOnly && !data.sample) parts.push("Archive search.");
      if (data.webNgrams && moment.listed.some((s) => s.seen.some((a) => a.inText))) parts.push("Includes matches in article text.");
      if (state.window) parts.push("Time range selected.");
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
      const element = h("button", { type: "button", className: main ? "solid" : "outline" }, label);
      element.addEventListener("click", act);
      return element;
    };
    const say = (title: string, advice: string, ...buttons: (HTMLElement | null)[]) => ({ title, advice, buttons: buttons.filter((b) => b !== null) });

    if (moment.listed.length > 0) return null;
    if (moment.ranked.length > 0) return say("You have read everything here", "Stories come back when they gain new reports.", button("Show read stories", actions.showRead, true));
    if (isSaved(state)) {
      if (state.kept.length === 0 && state.savedCount) {
        return say("Saved stories are hidden", "All their outlets are hidden. Your saved copies are still in this browser.",
          button("Review outlets", () => byId("outlets", HTMLButtonElement).click(), true));
      }
      if (state.kept.length === 0) return say("No saved stories yet", "Use the bookmark beside a story to keep it here.", button("See the top stories", () => actions.goTo("top"), true));
    } else if (!data) {
      if (state.failure) {
        const { title, advice } = explain(state.failure, state.retrying);
        return say(title, advice, state.failure.code === "bad_request"
          ? button("Edit search", () => byId("advanced", HTMLButtonElement).click(), true)
          : button(state.retrying ? "Try now" : "Try again", actions.retry, true));
      }
      return say(state.view === "home" ? "Finding the top stories" : `Searching for ${state.query.q}`, state.adding ? "Nothing matches in headlines or summaries so far. GDELT is now checking the full text of articles, which can take a minute." : "");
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
    if (state.view === "home" && isSection(state.tab) && !data?.sample) return say("No stories here at the moment", "Few outlets are reporting on this subject.", button("See the top stories", () => actions.goTo("top"), true));
    if (state.view === "home" && data?.sample) return say("No sample stories in this section", "This copy holds only recorded articles about earthquakes.", button("See the top stories", () => actions.goTo("top"), true));
    if (state.view === "home") {
      return say("Search for a topic to begin", "This server does not keep the articles needed to work out the top stories.");
    }
    const { q, country, timespan } = state.query;
    if (data?.archiveOnly) return say("No archived reports match", "Try a different period or remove a publisher or language filter.", button("Edit search", () => byId("advanced", HTMLButtonElement).click(), true));
    if (data?.sample) {
      return say(
        `Nothing about ${q} in the sample data`,
        "This copy holds only recorded articles about earthquakes, and does not contact GDELT. Searches for other topics need the live version.",
        button("Show the earthquake articles", () => actions.search({ q: "earthquake", timespan: "7d" }), true),
      );
    }
    return say(
      `Nothing about ${q}${country ? ` from ${country.name}` : ""} in the ${TIMESPANS[timespan].description}`,
      "All your words have to match, so fewer words find more.",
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
  if (isSaved(state)) return ["Stories saved in this browser include new reports when they appear among the top stories."];
  if (state.view === "home") {
    return [
      state.tab === "top"
        ? `Top stories draws on the last ${state.hours} hours of English-language reporting. Each story has coverage from at least five sites across three publisher countries.`
        : `This section ranks stories from the last ${state.hours} hours of English-language reporting. Each has at least three sites covering it. Headlines, publishers’ sections and GDELT topics help identify the subject.`,
      "Top now weighs the range of reporting, how recently new outlets joined and signs of public impact described in different headlines. Repeated headlines count less. Similar stories are spaced out near the top.",
      "Where available, repeated phrases in GDELT Web NGrams help identify topics and related coverage. A phrase match alone cannot put a story on the front page.",
      "Times show when GDELT first saw a report. An earlier publication date counts toward its age when available. Countries refer to publishers. Grouping and ranking are automatic and can make mistakes. Search includes other languages.",
    ];
  }
  const lines = ["Reports with similar headlines are shown as one story. This is done by a program, so now and then a story is split or two are joined."];
  if (data.webNgrams) {
    const { from, to } = data.webNgrams;
    const stamp = (t: number) => new Date(t).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
    lines.push(`Alongside headlines and summaries, we searched GDELT Web NGrams from ${stamp(from)} to ${stamp(to)}. Coverage can have gaps.`);
    lines.push('“In article text” means GDELT found the words inside the article. A mention may be brief. Use quotation marks for a phrase of up to four words.');
    if (data.pending) lines.push("GDELT’s full search may add more reports.");
  } else if (data.archiveOnly) lines.push("Only archived headlines and summaries are searched for this view.");
  else if (data.pending) {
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
