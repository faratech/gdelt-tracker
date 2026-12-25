import { findCountry } from "../shared/countries.ts";
import { keywordProblem, paramsFromQuery, queryFromParams, type SearchQuery } from "../shared/query.ts";
import { isTimespan, MINUTE, TIMESPANS } from "../shared/time.ts";
import { setUpDialogs, toast } from "./dialogs.ts";
import { h, storage } from "./dom.ts";
import { icon, type IconName } from "./icons.ts";
import { Loader, newestSeen } from "./loader.ts";
import { MAX_SAVED, SavedSearches } from "./saved.ts";
import { visibleStories, type MapMode, type Sort, type State, type View } from "./state.ts";
import { check, el, PageView, prefersEnglish, setIcon } from "./view.ts";

const state: State = {
  ...fromAddress(),
  data: null,
  stories: [],
  hours: 12,
  loading: false,
  adding: false,
  failure: null,
  retrying: false,
  language: null,
  range: null,
  open: null,
  sort: null,
  translations: new Map(),
  translating: false,
  english: prefersEnglish(),
  mode: "circles",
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

function search(query: Partial<SearchQuery>): void {
  const { country = null } = query;
  // A new topic starts afresh; a new period keeps the country that was chosen.
  const kept = country?.name ?? (query.q === undefined ? state.country : null);
  Object.assign(state, { view: "search", sort: null, query: { ...state.query, ...query, country }, country: kept });
  history.pushState(null, "", address());
  void loader.load();
}

function goHome(): void {
  Object.assign(state, { view: "home", sort: null, country: null });
  history.pushState(null, "", address());
  void loader.load();
  void saved.count();
}

function selectCountry(country: string | null): void {
  state.country = country === state.country ? null : country;
  history.replaceState(null, "", address());
  if (state.country) view.map.reveal(state.country);
  if (state.query.country && state.country !== state.query.country.name) {
    // Leaving a country-only search: go back to the worldwide one.
    state.query = { ...state.query, country: null };
    void loader.load({ keep: true });
    return;
  }
  view.render();
}

function searchOnlyCountry(): void {
  const country = findCountry(state.country);
  if (!country) return;
  state.query = { ...state.query, country };
  void loader.load({ keep: true });
}

const saved = new SavedSearches();
const loader = new Loader(state, {
  render: (keepPlace) => view.render(keepPlace),
  headlines: () => view.renderHeadlines(),
  waiting: (label) => {
    el.newArticles.hidden = label === "";
    el.newArticles.textContent = label;
  },
  shown: () => {
    if (state.view === "search") saved.markSeen(state.query, newestSeen(state.stories));
  },
});
const view = new PageView(
  state,
  saved,
  {
    selectCountry,
    searchOnlyCountry,
    search,
    openStory: (key) => {
      state.open = key;
      view.render(true);
    },
    setRange: (range) => {
      state.range = range;
      view.render();
    },
    setLanguage: (language) => {
      state.language = language;
      view.render();
    },
    clearFilters: () => {
      state.language = null;
      state.range = null;
      if (state.country) selectCountry(null);
      else view.render();
    },
    retry: () => void loader.load({ keep: state.data !== null }),
  },
  isDark(),
);
saved.onChange = () => view.renderSaved();

setUpDialogs(
  () => state,
  () =>
    visibleStories(state).flatMap((story) =>
      story.articles.map((a) => ({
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

function segments<T extends string>(fieldset: HTMLFieldSetElement, choices: [T, string, string?][], onPick: (value: T) => void): void {
  for (const [value, label, title] of choices) {
    const input = h("input", { type: "radio", name: fieldset.id, value });
    if (title) input.setAttribute("aria-label", title);
    input.addEventListener("change", () => onPick(value));
    fieldset.append(h("label", { title: title ?? "" }, input, h("span", null, label)));
  }
}

segments(
  el.timespan,
  Object.entries(TIMESPANS).map(([value, t]) => [value, t.label, `Search the ${t.description}`]),
  (value) => {
    if (isTimespan(value)) search({ timespan: value });
  },
);
segments<MapMode>(
  el.mode,
  [["circles", "Circles"], ["groups", "Groups", "Groups: merge nearby countries"], ["heat", "Heat"]],
  (mode) => {
    state.mode = mode;
    view.render(true);
  },
);
// Only a phone shows these; a wider screen has room for both.
segments<"stories" | "map">(el.tabs, [["stories", "Stories"], ["map", "Map"]], (tab) => {
  el.layout.classList.toggle("show-map", tab === "map");
});
check(el.tabs, "stories");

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
el.save.addEventListener("click", () => {
  const known = saved.find(state.query) !== undefined;
  if (!saved.toggle(state.query, newestSeen(state.stories))) toast(`You can save up to ${MAX_SAVED} searches. Remove one first.`);
  else toast(known ? "Removed from saved searches" : "Search saved. Find it on the home page.");
});
el.refresh.addEventListener("click", () => void loader.load({ refresh: true, keep: true }));
el.newArticles.addEventListener("click", () => {
  loader.reveal();
  document.getElementById("feed")?.focus({ preventScroll: true });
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
  view.renderHeadlines();
});
el.sort.addEventListener("change", () => {
  state.sort = el.sort.value as Sort;
  view.render();
});
el.toggleFeed.addEventListener("click", () => {
  el.layout.classList.toggle("wide-map");
  showMapSize();
});

function showMapSize(): void {
  const wide = el.layout.classList.contains("wide-map");
  setIcon(el.toggleFeed, wide ? "compress" : "expand", wide ? "Show the stories again" : "Expand the map");
  el.toggleFeed.setAttribute("aria-pressed", String(wide));
}

// ---- Theme -----------------------------------------------------------------

const systemDark = matchMedia("(prefers-color-scheme: dark)");

function isDark(): boolean {
  const chosen = document.documentElement.dataset.theme;
  return chosen ? chosen === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
}

function showTheme(): void {
  const dark = isDark();
  setIcon(el.theme, dark ? "sun" : "moon", dark ? "Use the light theme" : "Use the dark theme");
  view.map.setTheme(dark);
}

el.theme.addEventListener("click", () => {
  const theme = isDark() ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  storage.set("theme", theme);
  showTheme();
});
systemDark.addEventListener("change", showTheme);

// ---- Start -----------------------------------------------------------------

window.addEventListener("popstate", () => {
  Object.assign(state, fromAddress(), { sort: null });
  void loader.load();
});

setInterval(() => {
  if (document.hidden) return;
  view.refreshAges();
}, MINUTE);
setInterval(() => {
  if (!document.hidden && state.view === "home") void saved.count();
}, 2 * MINUTE);

showTheme();
showMapSize();
void loader.load();
void saved.count();
