import { findCountry } from "../shared/countries.ts";
import { keywordProblem, paramsFromQuery, queryFromParams, type SearchQuery } from "../shared/query.ts";
import { isTimespan, MINUTE, TIMESPANS } from "../shared/time.ts";
import { setUpDialogs, toast } from "./dialogs.ts";
import { STEPS } from "./dock.ts";
import { h, storage } from "./dom.ts";
import { icon, type IconName } from "./icons.ts";
import { Loader, newestSeen } from "./loader.ts";
import { MAX_SAVED, MAX_STORIES, readStories, SavedSearches, writeStories } from "./saved.ts";
import { look, period, sameStory, type State, type View } from "./state.ts";
import { el, PageView, prefersEnglish, setIcon } from "./view.ts";

/** How long each step of a replay is shown. */
const STEP_MS = 240;
/** During a replay, a story must be this much wider than the leader to take its place. */
const CLEARLY = 1.15;

const state: State = {
  ...fromAddress(),
  data: null,
  stories: [],
  kept: readStories(),
  hours: 12,
  loading: false,
  adding: false,
  failure: null,
  retrying: false,
  language: null,
  at: null,
  playing: null,
  focus: null,
  rank: "covered",
  panel: null,
  translations: new Map(),
  translating: false,
  english: prefersEnglish(),
  originals: new Set(),
};

/** The country in the address is a filter on the results, not a separate search. */
function fromAddress(): { view: View; query: SearchQuery; country: string | null } {
  const params = new URLSearchParams(location.search);
  const query = queryFromParams(params);
  return {
    view: params.get("q")?.trim() ? "search" : "home",
    query: { ...query, country: null },
    country: query.country?.name ?? null,
  };
}

/** The address of the current view, for the address bar and for sharing. */
function address(): string {
  const country = findCountry(state.country) ?? null;
  if (state.view === "search") return `/?${paramsFromQuery({ ...state.query, country })}`;
  return country ? `/?${new URLSearchParams({ country: country.name })}` : "/";
}

// ---- Actions ---------------------------------------------------------------

/** Start again with another view: its own order, the latest time, and nothing left of the last one. */
function open(changes: Partial<State>): void {
  stop();
  Object.assign(state, { rank: "covered", focus: null, at: null, panel: null, data: null, stories: [] }, changes);
  el.suggest.hidden = true;
  view.strip.toStart();
  view.globe.follow();
  void loader.load();
}

function search(query: Partial<SearchQuery>): void {
  const { country = null } = query;
  // A new topic starts afresh; a new period keeps the country that was chosen.
  const kept = country?.name ?? (query.q === undefined ? state.country : null);
  Object.assign(state, { view: "search", query: { ...state.query, ...query, country }, country: kept });
  history.pushState(null, "", address());
  open({});
}

function goHome(): void {
  Object.assign(state, { view: "home", country: null });
  history.pushState(null, "", address());
  open({});
  void saved.count();
}

function selectCountry(country: string | null): void {
  if (country === null && state.country === null) return;
  state.country = country === state.country ? null : country;
  history.replaceState(null, "", address());
  view.globe.follow();
  if (state.query.country && state.country !== state.query.country.name) {
    // Leaving a country-only search: go back to the worldwide one.
    state.query = { ...state.query, country: null };
    stop();
    void loader.load({ keep: true });
    return;
  }
  view.render();
}

function searchOnlyCountry(): void {
  const country = findCountry(state.country);
  if (!country) return;
  stop();
  state.query = { ...state.query, country };
  void loader.load({ keep: true });
}

function pick(key: string | null): void {
  if (state.playing) stop();
  state.focus = key;
  // On a phone the panel covers the story that was just picked.
  if (state.panel === "stories" && matchMedia("(max-width: 760px)").matches) state.panel = null;
  view.globe.follow();
  view.render();
}

// ---- Time ------------------------------------------------------------------

let timer: ReturnType<typeof setInterval> | undefined;

function stop(): void {
  clearInterval(timer);
  state.playing = null;
}

function play(what: "story" | "all", from: number): void {
  stop();
  state.playing = what;
  state.at = from;
  if (what === "all") state.focus = null;
  view.globe.follow();
  timer = setInterval(advance, STEP_MS);
  lead();
  view.render();
}

function advance(): void {
  const { from, to } = period(state);
  const step = (to - from) / STEPS;
  const next = (state.at ?? to) + step;
  if (next > to - step / 2) {
    if (state.playing === "all") state.focus = null;
    state.at = null;
    stop();
  } else {
    state.at = next;
    lead();
  }
  view.render();
}

/** While all the news plays, show the story in the lead. A close race does not make it flicker. */
function lead(): void {
  if (state.playing !== "all" || state.view !== "home") return;
  const { ranked } = look(state);
  const [first] = ranked;
  const held = ranked.find((s) => s.story.key === state.focus);
  if (first && (!held || first.reach > held.reach * CLEARLY + 1)) state.focus = first.story.key;
}

function toggle(): void {
  if (state.playing) {
    stop();
    view.render();
    return;
  }
  const { from, to } = period(state);
  if (state.at !== null) play(state.focus ? "story" : "all", state.at);
  else play("all", from + (3 * (to - from)) / STEPS);
}

function replay(): void {
  const { focus } = view.moment;
  if (!focus) {
    const { from, to } = period(state);
    play("all", from + (to - from) / STEPS);
    return;
  }
  const { from, to } = period(state);
  const step = (to - from) / STEPS;
  const first = Math.max(from, focus.story.articles.findLast((a) => a.seenAt !== null)?.seenAt ?? from);
  state.focus = focus.story.key;
  play("story", from + Math.ceil((first - from) / step) * step);
}

// ---- Set-up ----------------------------------------------------------------

const saved = new SavedSearches();
const loader = new Loader(state, {
  render: () => {
    if (state.playing && state.at === null) stop();
    view.render();
  },
  headlines: () => view.render(),
  waiting: (label) => {
    el.newArticles.hidden = label === "";
    el.newArticles.textContent = label;
  },
  shown: () => {
    if (state.view === "search") saved.markSeen(state.query, newestSeen(state.stories));
  },
});
const view = new PageView(state, saved, {
  selectCountry,
  searchOnlyCountry,
  search,
  pick,
  toggle,
  setRank: (rank) => {
    stop();
    Object.assign(state, { rank, focus: null, at: null });
    view.strip.toStart();
    view.globe.follow();
    view.render();
  },
  setPanel: (tab) => {
    state.panel = tab;
    view.render();
  },
  seek: (time) => {
    // Stay with the story on show, whichever leads at that time.
    state.focus ??= view.moment.focus?.story.key ?? null;
    stop();
    state.at = time;
    view.render();
  },
  clearFilters,
  swap: (article) => {
    if (!state.originals.delete(article.url)) state.originals.add(article.url);
    view.render();
  },
  retry: () => void loader.load({ keep: state.data !== null }),
});
saved.onChange = () => view.renderSaved();

function clearFilters(): void {
  state.language = null;
  if (state.country) selectCountry(null);
  else view.render();
}

setUpDialogs(
  () => state,
  () =>
    look(state).ranked.flatMap(({ story, seen }) =>
      seen.map((a) => ({
        ...a,
        titleEnglish: a.language === "English" ? a.title : (state.translations.get(a.url) ?? null),
        story: story.lead.title,
      })),
    ),
);

// ---- Controls --------------------------------------------------------------

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-icon]")) {
  button.prepend(icon(button.dataset.icon as IconName));
  button.title = button.getAttribute("aria-label") ?? "";
}
el.timespan.append(...Object.entries(TIMESPANS).map(([value, t]) => h("option", { value }, t.description.replace(/^l/, "L"))));

el.home.addEventListener("click", (event) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  goHome();
});
el.search.addEventListener("submit", (event) => {
  event.preventDefault();
  const problem = keywordProblem(el.q.value);
  el.q.setCustomValidity(problem ?? "");
  if (problem) {
    el.q.reportValidity();
    return;
  }
  el.q.blur();
  search({ q: el.q.value.trim() });
});
el.q.addEventListener("input", () => el.q.setCustomValidity(""));
el.q.addEventListener("focus", () => (el.suggest.hidden = false));
el.q.addEventListener("click", () => (el.suggest.hidden = false));
el.search.addEventListener("focusout", (event) => {
  if (!(event.relatedTarget instanceof Node && el.search.contains(event.relatedTarget))) el.suggest.hidden = true;
});
el.search.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || el.suggest.hidden) return;
  event.preventDefault();
  if (el.suggest.contains(document.activeElement)) el.q.focus();
  el.suggest.hidden = true;
});
// Pressing on a suggestion must not close the list before the click arrives, as Safari does not focus buttons.
el.suggest.addEventListener("pointerdown", (event) => event.preventDefault());
el.save.addEventListener("click", () => {
  const known = saved.find(state.query) !== undefined;
  if (!saved.toggle(state.query, newestSeen(state.stories))) toast(`You can save up to ${MAX_SAVED} searches. Remove one first.`);
  else toast(known ? "Removed from saved searches" : "Search saved. Select the search box to find it again.");
});
el.keep.addEventListener("click", () => {
  const story = view.moment.focus?.story;
  if (!story) return;
  const known = sameStory(state.kept, story);
  if (!known && state.kept.length >= MAX_STORIES) {
    toast(`You can save up to ${MAX_STORIES} stories. Remove one first.`);
    return;
  }
  state.kept = known ? state.kept.filter((s) => s !== known) : [story, ...state.kept];
  writeStories(state.kept);
  toast(known ? "Removed from saved stories" : "Story saved. Find it under Saved on the home page.");
  view.render();
});
el.back.addEventListener("click", () => pick(null));
el.replay.addEventListener("click", replay);
el.read.addEventListener("click", () => {
  state.panel = "reports";
  view.render();
});
el.all.addEventListener("click", () => {
  state.panel = state.panel === "stories" ? null : "stories";
  view.render();
});
el.follow.addEventListener("click", () => view.globe.follow());
el.previous.addEventListener("click", () => view.strip.step(-1));
el.next.addEventListener("click", () => view.strip.step(1));
el.clear.addEventListener("click", clearFilters);
el.refresh.addEventListener("click", () => {
  stop();
  void loader.load({ refresh: true, keep: true });
});
el.newArticles.addEventListener("click", () => {
  stop();
  loader.reveal();
});
el.timespan.addEventListener("change", () => {
  if (isTimespan(el.timespan.value)) search({ timespan: el.timespan.value });
});
el.country.addEventListener("change", () => selectCountry(el.country.value || null));
el.language.addEventListener("change", () => {
  state.language = el.language.value || null;
  view.render();
});
el.english.addEventListener("change", () => {
  state.english = el.english.checked;
  storage.set("english", state.english ? "1" : "0");
  loader.retranslate();
  view.render();
});

// ---- Theme -----------------------------------------------------------------

const systemDark = matchMedia("(prefers-color-scheme: dark)");

function isDark(): boolean {
  const chosen = document.documentElement.dataset.theme;
  return chosen ? chosen === "dark" : systemDark.matches;
}

function showTheme(): void {
  setIcon(el.theme, "theme", isDark() ? "Use light colours" : "Use dark colours");
  view.globe.setTheme();
}

el.theme.addEventListener("click", () => {
  const theme = isDark() ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  storage.set("theme", theme);
  showTheme();
});
systemDark.addEventListener("change", showTheme);

// ---- Start -----------------------------------------------------------------

window.addEventListener("popstate", () => open(fromAddress()));
window.addEventListener("storage", (event) => {
  if (event.key !== "stories") return;
  state.kept = readStories();
  view.render();
});

// Ages change while the page stays open.
setInterval(() => {
  if (!document.hidden && !state.playing) view.render();
}, MINUTE);
setInterval(() => {
  if (!document.hidden) void saved.count();
}, 2 * MINUTE);

showTheme();
void loader.load();
void saved.count();
