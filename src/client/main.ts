import { findCountry } from "../shared/countries.ts";
import { setUpInstall } from "./install.ts";
import { readDigest } from "./briefing.ts";
import { setUpWatchlist } from "./watchlist.ts";
import { setUpAnalytics } from "./analytics.ts";
import { snapshot } from "./report.ts";
import { setUpSearch } from "./search.ts";
import { keywordProblem, queryKey, type SearchQuery } from "../shared/query.ts";
import type { Story } from "../shared/stories.ts";
import { isTimespan, MINUTE, TIMESPANS } from "../shared/time.ts";
import type { StoryResponse } from "../shared/types.ts";
import { addressOf, hasPage, readAddress, type Place } from "./address.ts";
import { setUpDialogs, toast } from "./dialogs.ts";
import { setUpRange } from "./timeRange.ts";
import { STEPS } from "./dock.ts";
import { byId, h, storage } from "./dom.ts";
import { icon, type IconName } from "./icons.ts";
import { Loader, newestSeen } from "./loader.ts";
import { setUpOutlets } from "./outlets.ts";
import { Outlets, ReadStories, storyWith } from "./prefs.ts";
import { MAX_SAVED, MAX_STORIES, readStories, SavedSearches, visibleSaved, writeStories } from "./saved.ts";
import { coverageId, asked, candidates, look, period, sameStory, visibleStory, type State } from "./state.ts";
import { el, PageView, prefersEnglish, setIcon } from "./view.ts";

/** How long each step of a replay is shown. */
const STEP_MS = 240;
/** During a replay, a story must be this much wider than the leader to take its place. */
const CLEARLY = 1.15;

/** What each entry of the browser's history notes. */
interface Entry {
  fromList?: boolean;
  tab?: State["tab"];
}
const entry = (): Entry => (history.state as Entry | null) ?? {};
const here = (): Place => readAddress(location, entry().tab);

const { story: wanted, ...start } = here();
const outlets = new Outlets();
let storedStories = readStories();
const savedView = () => ({ kept: visibleSaved(storedStories, outlets), savedCount: storedStories.length });
const state: State = {
  ...start,
  wanted,
  data: null,
  stories: [],
  page: null,
  paging: false,
  ...savedView(),
  hours: 12,
  loading: false,
  adding: false,
  failure: null,
  retrying: false,
  language: null,
  at: null,
  window: null,
  playing: null,
  focus: null,
  reading: false,
  hover: null,
  globe: false,
  rank: hasPage(start) ? "top" : "covered",
  read: new ReadStories(),
  pictures: storage.get("pictures") !== "0",
  hideRead: storage.get("hide-read") === "1",
  translations: new Map(),
  translating: false,
  groupLanguages: storage.get("group-languages") === "1",
  aiAvailable: false,
  aiRouter: false,
  aiLocal: false,
  newsDesk: document.documentElement.hasAttribute("data-desk"),
  english: prefersEnglish(),
  summaries: new Map(),
  originals: new Set(),
};

// ---- Moving around ---------------------------------------------------------

/** Where the list was when a story was opened. */
let listPlace = 0;

/** Go to an address of this page. */
function go(href: string, { replace = false } = {}): void {
  if (!state.reading) listPlace = scrollY;
  // The list is one step back when a story was opened from it, but not when it was opened from "Your topics".
  const next = readAddress(new URL(href, location.href), state.tab);
  const now = here();
  const fromList = replace ? entry().fromList : now.story === null && addressOf(next, { story: null }) === addressOf(now);
  const note: Entry = { fromList, tab: next.tab };
  history[replace ? "replaceState" : "pushState"](note, "", href);
  follow();
}

/** Show what the address says, loading only what is not there yet. */
function follow(): void {
  const { story, ...next } = here();
  const { query } = state;
  const same =
    state.data !== null && !next.invalidFilters && next.view === state.view && next.tab === state.tab &&
    (next.view === "home" || (queryKey({ ...next.query, country: null }) === queryKey({ ...query, country: null }) && (query.country === null || query.country.name === next.country)));
  stop();
  state.globe = false;
  state.hover = null;
  state.wanted = story;
  if (story !== null && hasPage(next)) void loader.open(story);
  else loader.close();
  if (same) {
    const wasReading = state.reading;
    state.country = next.country;
    openWanted();
    view.globe.follow();
    view.render();
    if (state.reading) scrollTo(0, 0);
    else if (wasReading) scrollTo(0, listPlace);
    if (state.reading !== wasReading || state.reading) focusOn();
    return;
  }
  Object.assign(state, next, { rank: hasPage(next) ? "top" : "covered", focus: null, reading: false, at: null, window: null, data: null, stories: [] });
  el.suggest.hidden = true;
  view.globe.follow();
  scrollTo(0, 0);
  void loader.load();
  void refreshSaved();
}

/** Put a story's proper address in place of another that led to it, so that everyone shares the same one. */
function useAddress(path: string): void {
  if (here().story === null || location.pathname === path) return;
  const { country } = here();
  history.replaceState(history.state, "", path + (country ? `?${new URLSearchParams({ country })}` : ""));
}

/** Tell those who cannot see it that another page is shown, and let the keyboard go on from there. */
function focusOn(): void {
  const { focus } = view.moment;
  if (state.reading) byId("story-title", HTMLHeadingElement).focus({ preventScroll: true });
  else if (lastRead) view.list.restoreFocus(lastRead);
  lastRead = focus?.story.key ?? lastRead;
}
let lastRead: string | null = null;

/** Open the story in the address, or the list if there is none or it is not known. */
function openWanted(): void {
  const before = candidates(state).find((s) => s.key === state.focus);
  // What came while it was open has been seen too.
  if (state.reading && before) state.read.mark(before);
  const available = candidates(state);
  const story = state.wanted === null ? undefined
    : available.find((s) => coverageId(state, s.key) === state.wanted) ?? storyWith(available, state.wanted);
  state.focus = story?.key ?? null;
  state.reading = story !== undefined;
  if (!story) return;
  state.wanted = null;
  state.read.mark(story);
  void loader.translateSummaries(story.articles.filter((a) => a.summary));
}

function search(query: Partial<SearchQuery>): void {
  const { country = null } = query;
  // A new topic starts afresh; a new period keeps the country that was chosen.
  const kept = country?.name ?? (query.q === undefined ? state.country : null);
  state.data = null;
  const next = query.q === undefined ? { ...state.query, ...query } : { timespan: state.query.timespan, ...query, q: query.q };
  if (query.timespan && !query.range) delete next.range;
  go(addressOf(state, { view: "search", query: { ...next, country: null }, country: kept }));
}

function openStory(story: Story, replace: boolean): void {
  go(addressOf(state, { story: coverageId(state, story.key), title: story.lead.title }), { replace });
}

function backToList(): void {
  if (state.globe) return closeGlobe();
  if (!state.reading) return;
  if (entry().fromList) history.back();
  else go(addressOf(state));
}

/** Read the next or previous story, or on the full globe, look at it. */
function step(by: 1 | -1): void {
  const { ranked, focus } = view.moment;
  const at = focus ? ranked.findIndex((s) => s.story.key === focus.story.key) : by === 1 ? -1 : 0;
  if (state.globe) {
    const next = ranked[(at + by + ranked.length) % ranked.length];
    stop();
    state.focus = next?.story.key ?? null;
    view.globe.follow();
    view.render();
    return;
  }
  const rest = by === 1 ? ranked.slice(at + 1) : ranked.slice(0, Math.max(0, at)).reverse();
  const next = rest.find((s) => !state.hideRead || s.gained !== 0) ?? rest[0];
  if (next) openStory(next.story, true);
}

function selectCountry(country: string | null): void {
  if (country === null && state.country === null) return;
  state.country = country === state.country ? null : country;
  const { focus } = view.moment;
  const open = state.reading && focus ? { story: coverageId(state, focus.story.key), title: focus.story.lead.title } : {};
  history.replaceState(history.state, "", addressOf(state, open));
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

// ---- The globe -------------------------------------------------------------

let globeOpener: Element | null = null;

function openGlobe(): void {
  globeOpener = document.activeElement;
  state.globe = true;
  state.hover = null;
  view.render();
  el.expand.focus();
}

function closeGlobe(): void {
  state.globe = false;
  if (state.playing) stop();
  state.at = null;
  // In the list no story is chosen.
  if (!state.reading) state.focus = null;
  view.globe.follow();
  view.render();
  if (globeOpener instanceof HTMLElement) globeOpener.focus({ preventScroll: true });
}

function keep(story: Story): void {
  const known = sameStory(storedStories, story);
  if (!known && storedStories.length >= MAX_STORIES) {
    toast(`You can save up to ${MAX_STORIES} stories. Remove one first.`);
    return;
  }
  storedStories = known ? storedStories.filter((s) => s !== known) : [story, ...storedStories];
  writeStories(storedStories);
  Object.assign(state, savedView());
  toast(known ? "Removed from saved stories" : "Story saved. Find it under Saved.");
  view.render();
  // Removing the last one leaves nothing to read.
  if (state.reading && !view.moment.focus) backToList();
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
  if (what === "all" && !state.reading) state.focus = null;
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
    if (state.playing === "all" && !state.reading) state.focus = null;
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
  if (state.playing !== "all" || state.view !== "home" || !state.globe) return;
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
  // It is seen best on the whole page.
  if (!state.globe) openGlobe();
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

const saved = new SavedSearches(outlets);
let headlineFrame = 0;
const loader = new Loader(state, outlets, {
  render: () => {
    if (state.playing && state.at === null) stop();
    if (state.wanted && !state.reading && (state.data || state.page)) openWanted();
    view.render();
  },
  headlines: () => {
    if (headlineFrame) return;
    headlineFrame = requestAnimationFrame(() => {
      headlineFrame = 0;
      view.render();
    });
  },
  opened: useAddress,
  waiting: (label) => {
    el.newArticles.hidden = label === "";
    el.newArticles.textContent = label;
  },
  shown: () => {
    if (state.view === "search") saved.markSeen(asked(state), newestSeen(state));
  },
});
const view = new PageView(state, saved, {
  selectCountry,
  searchOnlyCountry,
  search,
  goTo: (tab) => go(addressOf(state, { view: "home", tab, country: null })),
  toggle,
  replay,
  step,
  keep,
  back: backToList,
  prefers: loader.prefers,
  hover: (key) => {
    if (state.hover === key || state.playing || state.globe || state.reading) return;
    state.hover = key;
    view.renderSide();
  },
  setRank: (rank) => {
    stop();
    Object.assign(state, { rank, at: null });
    view.globe.follow();
    view.render();
  },
  seek: (time) => {
    stop();
    state.at = time;
    view.render();
  },
  clearFilters,
  showRead: () => setHideRead(false),
  swap: (article) => {
    if (!state.originals.delete(article.url)) state.originals.add(article.url);
    view.render();
  },
  retry: () => void loader.load({ keep: state.data !== null }),
});
setUpRange(state, (window) => {
  stop();
  state.window = window;
  state.at = null;
  state.hover = null;
  view.render();
});
const builder = setUpSearch(state, search, () => {
  loader.regroup();
  view.render();
}, (available, local, router, desk) => {
  if (state.aiAvailable === available && state.aiLocal === local && state.aiRouter === router && state.newsDesk === desk) return;
  state.aiAvailable = available;
  state.aiLocal = local;
  state.aiRouter = router;
  state.newsDesk = desk;
  view.render();
});
const watchlist = setUpWatchlist(saved, search, () => builder.open(true));
byId("digest", HTMLButtonElement).onclick = () => void readDigest(state, view.moment.listed);
const capture = () => snapshot(state, view.moment);
setUpAnalytics(capture, saved, watchlist.track);
saved.onChange = () => {
  watchlist.update();
  view.render();
};

/** The home page shows stories of the saved searches, and other pages only a count of what is new. */
const refreshSaved = (): Promise<void> => (state.view === "home" ? saved.loadTopics() : saved.count());

function setHideRead(hide: boolean): void {
  state.hideRead = hide;
  storage.set("hide-read", hide ? "1" : "0");
  view.render();
}

/** After a choice of outlets: work everything out again without the hidden ones. */
function applyOutlets(): void {
  const wasReading = state.reading;
  const selected = view.moment.focus?.story;
  Object.assign(state, savedView());
  loader.regroup();
  if (selected) {
    const current = sameStory(candidates(state), selected);
    state.focus = current?.key ?? null;
    if (!current) state.reading = false;
    else if (wasReading && !hasPage(state) && current.key !== selected.key) {
      history.replaceState(history.state, "", addressOf(state, { story: coverageId(state, current.key), title: current.lead.title }));
    }
  }
  saved.resetOutlets();
  void refreshSaved();
  if (wasReading && !state.reading) {
    if (entry().fromList) history.back();
    else go(addressOf(state), { replace: true });
  }
}
const chooseOutlet = setUpOutlets(outlets, applyOutlets);

function clearFilters(): void {
  state.language = null;
  state.window = null;
  state.at = null;
  stop();
  if (state.country) selectCountry(null);
  else view.render();
}

setUpDialogs(
  () => state,
  capture,
  () =>
    (state.reading && view.moment.focus ? [view.moment.focus] : view.moment.listed).flatMap((standing) =>
      standing.seen.map((a) => ({
        ...a,
        titleEnglish: a.language === "English" ? a.title : (state.translations.get(a.url) ?? null),
        story: visibleStory(standing).lead.title,
      })),
    ),
);

// ---- Controls --------------------------------------------------------------

if (el.home.textContent === "GDELT tracker") {
  el.home.lastChild?.replaceWith("GDELT ", h("span", { className: "brand-name" }, "tracker"));
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-icon]")) {
  button.prepend(icon(button.dataset.icon as IconName));
  button.title = button.getAttribute("aria-label") ?? "";
}
el.timespan.append(...Object.entries(TIMESPANS).map(([value, t]) => h("option", { value }, t.description.replace(/^l/, "L"))));

// Links within the page only change what it shows. Opening one in a new tab works as for any link.
document.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const link = target?.closest<HTMLAnchorElement>("a[data-go]");
  if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.button === 0) {
    event.preventDefault();
    // Pressed again, a section is loaded afresh.
    if (link.href === location.href) state.data = null;
    go(link.getAttribute("href") ?? "/", { replace: link.hasAttribute("data-replace") });
    return;
  }
  const dots = target?.closest<HTMLElement>("[data-outlet]");
  if (dots?.dataset.outlet) chooseOutlet(dots, dots.dataset.outlet);
});
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  if (!(event.target instanceof Element)) return;
  // Dialogs, menus and fields have their own use for keys.
  if (event.target.closest("dialog, input:not([type=checkbox], [type=radio]), select") || document.querySelector("dialog[open]")) return;
  if (event.key === "Escape") backToList();
  else if (state.globe) return;
  else if (event.key === "/") {
    event.preventDefault();
    el.q.focus();
  } else if (event.key === "j" || event.key === "k") {
    const by = event.key === "j" ? 1 : -1;
    if (state.reading) step(by);
    else view.list.step(by);
  }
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
  const known = saved.find(asked(state)) !== undefined;
  if (!saved.toggle(asked(state), newestSeen(state))) toast(`You can save up to ${MAX_SAVED} searches. Remove one first.`);
  else toast(known ? "Removed from your watchlist" : "Added to your watchlist. Find recent stories under Your topics.");
});
el.replay.addEventListener("click", replay);
el.readShown.addEventListener("click", () => {
  const story = view.moment.focus?.story;
  if (!story) return;
  const { reading } = state;
  closeGlobe();
  if (!reading) openStory(story, false);
});
el.expand.addEventListener("click", () => (state.globe ? closeGlobe() : openGlobe()));
el.openGlobe.addEventListener("click", openGlobe);
el.follow.addEventListener("click", () => view.globe.follow());
el.previous.addEventListener("click", () => step(-1));
el.next.addEventListener("click", () => step(1));
el.pictures.addEventListener("change", () => {
  state.pictures = el.pictures.checked;
  storage.set("pictures", state.pictures ? "1" : "0");
  view.render();
});
el.hideRead.addEventListener("change", () => setHideRead(el.hideRead.checked));
el.clear.addEventListener("click", clearFilters);
el.refresh.addEventListener("click", () => {
  stop();
  void loader.load({ refresh: true, keep: true });
});
el.newArticles.addEventListener("click", () => {
  stop();
  loader.reveal();
  scrollTo(0, 0);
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
  if (state.groupLanguages) loader.regroup();
  loader.retranslate();
  view.render();
});

// ---- Theme -----------------------------------------------------------------

setUpInstall();

const systemDark = matchMedia("(prefers-color-scheme: dark)");

function isDark(): boolean {
  const chosen = document.documentElement.dataset.theme;
  return chosen ? chosen === "dark" : systemDark.matches;
}

function showTheme(): void {
  setIcon(el.theme, isDark() ? "sun" : "moon", isDark() ? "Use light colours" : "Use dark colours");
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

history.scrollRestoration = "manual";
window.addEventListener("popstate", follow);
window.addEventListener("storage", (event) => {
  // Another tab changed them.
  if (event.key === "stories") {
    storedStories = readStories();
    Object.assign(state, savedView());
  } else if (event.key === "read") state.read.reload();
  else if (event.key === "outlets") {
    outlets.reload();
    return applyOutlets();
  } else return;
  view.render();
});

// Ages change while the page stays open.
setInterval(() => {
  if (!document.hidden && !state.playing) view.render();
}, MINUTE);
setInterval(() => {
  if (!document.hidden) void refreshSaved();
}, 2 * MINUTE);

showTheme();
// A story's page comes with the story in it.
const given = document.getElementById("story-data")?.textContent;
if (given) {
  const page = JSON.parse(given) as StoryResponse;
  useAddress(page.path);
  loader.embed(page);
} else if (wanted !== null && hasPage(state)) void loader.open(wanted);
void loader.load();
void refreshSaved();
