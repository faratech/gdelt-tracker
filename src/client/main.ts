import { findCountry } from "../shared/countries.ts";
import { keywordProblem, paramsFromQuery, queryFromParams, type SearchQuery } from "../shared/query.ts";
import { formatAge, isTimespan, MINUTE, TIMESPANS } from "../shared/time.ts";
import type { Article, NewsResponse } from "../shared/types.ts";
import { ApiError, fetchNews, fetchTranslations, type Failure } from "./api.ts";
import { setUpDialogs } from "./dialogs.ts";
import { byId, h, plural, storage } from "./dom.ts";
import { Feed } from "./feed.ts";
import { icon, type IconName } from "./icons.ts";
import { NewsMap, toPlaces } from "./map.ts";
import { countBy, filtered, sorted, type MapMode, type Sort, type State } from "./state.ts";
import { formatRange, Timeline } from "./timeline.ts";

const el = {
  layout: byId("layout", HTMLElement),
  search: byId("search", HTMLFormElement),
  q: byId("q", HTMLInputElement),
  timespan: byId("timespan", HTMLFieldSetElement),
  mode: byId("mode", HTMLFieldSetElement),
  theme: byId("theme", HTMLButtonElement),
  fullscreen: byId("fullscreen", HTMLButtonElement),
  toggleFeed: byId("toggle-feed", HTMLButtonElement),
  resize: byId("resize", HTMLDivElement),
  mapNote: byId("map-note", HTMLParagraphElement),
  summary: byId("summary", HTMLHeadingElement),
  status: byId("status", HTMLParagraphElement),
  refresh: byId("refresh", HTMLButtonElement),
  country: byId("country", HTMLSelectElement),
  language: byId("language", HTMLSelectElement),
  sort: byId("sort", HTMLSelectElement),
  englishRow: byId("english-row", HTMLLabelElement),
  english: byId("english", HTMLInputElement),
  translating: byId("translating", HTMLSpanElement),
  chips: byId("chips", HTMLDivElement),
  notice: byId("notice", HTMLDivElement),
  progress: byId("progress", HTMLDivElement),
};

const state: State = {
  ...fromAddress(),
  data: null,
  loading: false,
  adding: false,
  failure: null,
  retrying: false,
  language: null,
  range: null,
  sort: "newest",
  translations: new Map(),
  translating: false,
  english: storage.get("english") !== "0",
  mode: "circles",
};

/** The country in the address is a filter on the results, not a separate search. */
function fromAddress(): { query: SearchQuery; country: string | null } {
  const query = queryFromParams(new URLSearchParams(location.search));
  return { query: { ...query, country: null }, country: query.country?.name ?? null };
}

// ---- Loading ---------------------------------------------------------------

const AUTO_RETRIES = 3;

let current: AbortController | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

async function load({ refresh = false, keep = false, attempt = 0 } = {}): Promise<void> {
  clearTimeout(retryTimer);
  // A newer search replaces one still running.
  current?.abort();
  const controller = new AbortController();
  current = controller;
  state.loading = true;
  state.adding = false;
  state.translating = false;
  state.failure = null;
  render();

  try {
    const data = await fetchNews(state.query, { refresh, wait: false }, controller.signal);
    if (controller.signal.aborted) return;
    if (!keep) state.language = null;
    state.range = null;
    // With nothing found yet, keep the page in its loading state.
    show(data.pending && data.articles.length === 0 ? null : data, controller.signal);
    if (data.pending) await addFullResults(refresh, controller.signal);
  } catch (error) {
    if (controller.signal.aborted) return;
    fail(error, () => void load({ refresh, keep, attempt: attempt + 1 }), attempt);
    // Results for another search would be misleading under this one's name.
    if (!keep) state.data = null;
    state.loading = false;
    render();
  }
}

/** Wait for GDELT's own search, which can take a minute, and add what it finds. */
async function addFullResults(refresh: boolean, signal: AbortSignal, attempt = 0): Promise<void> {
  state.adding = true;
  state.loading = state.data === null;
  state.failure = null;
  render();
  try {
    const data = await fetchNews(state.query, { refresh, wait: true }, signal);
    if (signal.aborted) return;
    state.adding = false;
    show(data, signal, true);
  } catch (error) {
    if (signal.aborted) return;
    state.adding = false;
    state.loading = false;
    fail(error, () => void addFullResults(refresh, signal, attempt + 1), attempt);
    render();
  }
}

function show(data: NewsResponse | null, signal: AbortSignal, keepPlace = false): void {
  state.data = data;
  state.loading = data === null;
  render(keepPlace);
  if (data) void translate(data, signal);
}

/** Record a failure, and try again later if GDELT is only busy: its limit often clears within a minute. */
function fail(error: unknown, again: () => void, attempt: number): void {
  state.failure =
    error instanceof ApiError
      ? error.failure
      : { code: "internal", message: "The page could not read the reply." };
  const wait = "retryAfter" in state.failure ? state.failure.retryAfter : undefined;
  state.retrying = state.failure.code === "upstream_busy" && wait !== undefined && attempt < AUTO_RETRIES;
  if (state.retrying && wait !== undefined) retryTimer = setTimeout(again, wait * 1000);
}

/** Fetch English headlines. The page is complete without them, so failures only leave the originals. */
async function translate(data: NewsResponse, signal: AbortSignal): Promise<void> {
  const foreign = data.articles.some((a) => a.language !== "" && a.language !== "English");
  if (!state.english || !data.translates || !foreign) return;
  state.translating = true;
  try {
    await fetchTranslations(state.query, signal, (batch) => {
      for (const { url, title } of batch) state.translations.set(url, title);
      renderHeadlines();
    });
  } catch (error) {
    if (!signal.aborted) console.warn("Headlines could not be translated.", error);
  }
  if (signal.aborted) return;
  state.translating = false;
  renderHeadlines();
}

function renderHeadlines(): void {
  el.translating.textContent = state.translating ? "Translating…" : "";
  feed.update(visible(), state.country, Date.now(), true);
}

function search(query: Partial<SearchQuery>): void {
  state.query = { ...state.query, country: null, ...query };
  history.pushState(null, "", address());
  void load();
}

/** The address of the current view, for the address bar and for sharing. */
function address(): string {
  const country = findCountry(state.country) ?? null;
  return `/?${paramsFromQuery({ ...state.query, country })}`;
}

// ---- Actions ---------------------------------------------------------------

function selectCountry(country: string | null): void {
  state.country = country === state.country ? null : country;
  history.replaceState(null, "", address());
  if (state.country) map.reveal(state.country);
  if (state.query.country && state.country !== state.query.country.name) {
    // Leaving a country-only search: go back to the worldwide one.
    state.query = { ...state.query, country: null };
    void load({ keep: true });
    return;
  }
  render();
}

function searchOnlyCountry(): void {
  const country = findCountry(state.country);
  if (!country) return;
  state.query = { ...state.query, country };
  void load({ keep: true });
}

function clearFilters(): void {
  state.language = null;
  state.range = null;
  if (state.country) selectCountry(null);
  else render();
}

// ---- Rendering -------------------------------------------------------------

function visible(): Article[] {
  return sorted(filtered(state), state.sort);
}

function render(keepPlace = false): void {
  const now = Date.now();
  const { data } = state;
  const articles = visible();

  document.title = `${state.query.q} | GDELT tracker`;
  if (document.activeElement !== el.q) el.q.value = state.query.q;
  check(el.timespan, state.query.timespan);
  check(el.mode, state.mode);
  el.layout.classList.toggle("is-loading", state.loading);
  el.layout.setAttribute("aria-busy", String(state.loading));
  el.progress.hidden = !state.loading && !state.adding;
  el.refresh.disabled = state.loading;

  const { places } = toPlaces(filtered(state, "country"));
  const { unplaced } = toPlaces(articles);
  map.update(places, state.mode, state.country, now);
  el.mapNote.hidden = unplaced === 0;
  el.mapNote.textContent = `${plural(unplaced, "article")} with no known country, not on the map`;

  timeline.update(filtered(state, "range"), state.query.timespan, data?.fetchedAt ?? now, state.range);

  options(el.country, "All", countBy(filtered(state, "country"), "country"), state.country);
  options(el.language, "All", countBy(filtered(state, "language"), "language"), state.language);
  el.sort.value = state.sort;

  renderSummary(articles, now);
  renderChips();
  renderNotice(articles);
  el.englishRow.hidden = !data?.translates || !data.articles.some((a) => a.language !== "" && a.language !== "English");
  el.english.checked = state.english;
  el.translating.textContent = state.translating ? "Translating…" : "";
  feed.update(articles, state.country, now, keepPlace);
}

function renderSummary(articles: Article[], now: number): void {
  const { data } = state;
  if (!data) {
    el.summary.textContent = state.loading ? `Searching for ${state.query.q}` : "No results";
    el.status.textContent = state.loading ? "GDELT can take up to a minute when it is busy." : "";
    return;
  }
  const countries = countBy(articles, "country");
  const where = countries.length === 1 ? countries[0]?.[0] : plural(countries.length, "country", "countries");
  el.summary.textContent =
    articles.length === 0
      ? "No articles"
      : `${plural(articles.length, "article")} from ${where}`;

  const parts = [`Updated ${formatAge(data.fetchedAt, now).toLowerCase()}.`];
  if (data.sample) parts.unshift("Recorded articles about earthquakes, not live news.");
  if (data.stale) parts.unshift("GDELT is not answering, so this is an earlier result.");
  if (data.capped) parts.push("There may be more than are shown.");
  if (data.pending) {
    const scope = "These match in the headline or summary, from the last 24 hours.";
    parts.push(
      state.adding
        ? `${scope} Checking GDELT for more…`
        : `${scope} GDELT's full search is ${state.failure?.code === "upstream_busy" ? "busy" : "not answering"}${state.retrying ? ", so this page will try it again" : ""}.`,
    );
  }
  el.status.textContent = parts.join(" ");
  el.status.classList.toggle("is-warning", data.stale || data.sample);
}

function renderChips(): void {
  const chips: HTMLElement[] = [];
  const chip = (label: string, remove: () => void): void => {
    const button = h("button", { type: "button", className: "chip" }, label, icon("close"));
    button.setAttribute("aria-label", `Remove filter: ${label}`);
    button.addEventListener("click", remove);
    chips.push(button);
  };
  if (state.country) chip(state.country, () => selectCountry(null));
  if (state.language) {
    chip(state.language, () => {
      state.language = null;
      render();
    });
  }
  if (state.range) {
    chip(formatRange(state.range), () => {
      state.range = null;
      render();
    });
  }
  const more = state.country && !state.query.country && state.data?.capped;
  if (more) {
    const button = h("button", { type: "button", className: "link" }, `Search for more from ${state.country}`);
    button.addEventListener("click", searchOnlyCountry);
    chips.push(button);
  }
  el.chips.replaceChildren(...chips);
}

function renderNotice(articles: Article[]): void {
  // Quick results stand by themselves; the status line says what is missing.
  if (state.failure && !state.data?.pending) {
    const { title, advice } = explain(state.failure, state.retrying);
    const retry = h("button", { type: "button", className: "solid" }, state.retrying ? "Try now" : "Try again");
    retry.addEventListener("click", () => void load({ keep: state.data !== null }));
    el.notice.replaceChildren(notice(title, advice, state.failure.code === "bad_request" ? null : retry));
    return;
  }
  if (state.loading || !state.data || articles.length > 0) {
    el.notice.replaceChildren();
    if (!state.loading && articles.length > 0 && !storage.get("hintDismissed")) showHint();
    return;
  }
  if (state.data.articles.length > 0) {
    const clear = h("button", { type: "button", className: "solid" }, "Clear filters");
    clear.addEventListener("click", clearFilters);
    const search = state.country && !state.query.country
      ? h("button", { type: "button" }, `Search only ${state.country}`)
      : null;
    search?.addEventListener("click", searchOnlyCountry);
    el.notice.replaceChildren(
      notice("No loaded articles match these filters", "Remove a filter to see the rest.", clear, search),
    );
    return;
  }
  if (state.data.sample) {
    const go = h("button", { type: "button", className: "solid" }, "Show the earthquake articles");
    go.addEventListener("click", () => search({ q: "earthquake", timespan: "7d" }));
    el.notice.replaceChildren(
      notice(
        `Nothing about ${state.query.q} in the sample data`,
        "This copy holds only recorded articles about earthquakes, and does not contact GDELT. Searches for other topics need the live version.",
        go,
      ),
    );
    return;
  }
  const wider = state.query.timespan === "7d" ? null : h("button", { type: "button", className: "solid" }, "Search the last 7 days");
  wider?.addEventListener("click", () => search({ timespan: "7d" }));
  const back = state.query.country ? h("button", { type: "button" }, "Search all countries") : null;
  back?.addEventListener("click", () => selectCountry(null));
  const where = state.query.country ? ` from ${state.query.country.name}` : "";
  el.notice.replaceChildren(
    notice(
      `Nothing about ${state.query.q}${where} in the ${TIMESPANS[state.query.timespan].description}`,
      "Several words are searched as an exact phrase, so fewer words find more.",
      wider,
      back,
    ),
  );
}

function notice(title: string, advice: string, ...buttons: (HTMLElement | null)[]): HTMLElement {
  return h("div", { className: "notice" }, h("h3", null, title), h("p", null, advice), h("div", { className: "row" }, ...buttons));
}

function showHint(): void {
  const done = h("button", { type: "button" }, "Got it");
  done.addEventListener("click", () => {
    storage.set("hintDismissed", "1");
    el.notice.replaceChildren();
  });
  el.notice.replaceChildren(
    h(
      "div",
      { className: "notice hint" },
      h("p", null, "Circles show where outlets are based. Select one to see its articles, or drag across the time strip to pick a period."),
      done,
    ),
  );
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

function segments<T extends string>(fieldset: HTMLFieldSetElement, choices: [T, string, string?][], onPick: (value: T) => void): void {
  for (const [value, label, title] of choices) {
    const input = h("input", { type: "radio", name: fieldset.id, value });
    if (title) input.setAttribute("aria-label", title);
    input.addEventListener("change", () => onPick(value));
    fieldset.append(h("label", { title: title ?? "" }, input, h("span", null, label)));
  }
}

function check(fieldset: HTMLFieldSetElement, value: string): void {
  for (const input of fieldset.querySelectorAll("input")) input.checked = input.value === value;
}

// ---- Theme, fullscreen and layout ------------------------------------------

const systemDark = matchMedia("(prefers-color-scheme: dark)");

function isDark(): boolean {
  const chosen = document.documentElement.dataset.theme;
  return chosen ? chosen === "dark" : systemDark.matches;
}

function showTheme(): void {
  const dark = isDark();
  setIcon(el.theme, dark ? "sun" : "moon", dark ? "Use the light theme" : "Use the dark theme");
  map.setTheme(dark);
}

function showFullscreen(): void {
  const on = document.fullscreenElement !== null;
  setIcon(el.fullscreen, on ? "compress" : "expand", on ? "Leave fullscreen" : "Fullscreen");
}

function setIcon(button: HTMLButtonElement, name: IconName, label: string): void {
  button.replaceChildren(icon(name));
  button.setAttribute("aria-label", label);
  button.title = label;
}

/** Drag, or use the arrow keys, to give the list more or less of a small screen. */
function setUpResize(): void {
  const set = (percent: number): void => {
    const value = Math.round(Math.max(20, Math.min(80, percent)));
    el.layout.style.setProperty("--feed", `${value}%`);
    el.resize.setAttribute("aria-valuenow", String(value));
  };
  el.resize.addEventListener("pointerdown", (event) => {
    el.resize.setPointerCapture(event.pointerId);
  });
  el.resize.addEventListener("pointermove", (event) => {
    if (!el.resize.hasPointerCapture(event.pointerId)) return;
    const box = el.layout.getBoundingClientRect();
    set(((box.bottom - event.clientY) / box.height) * 100);
  });
  el.resize.addEventListener("keydown", (event) => {
    const step = { ArrowUp: 5, ArrowDown: -5 }[event.key];
    if (!step) return;
    event.preventDefault();
    set(Number(el.resize.getAttribute("aria-valuenow")) + step);
  });
}

// ---- Start -----------------------------------------------------------------

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-icon]")) {
  button.prepend(icon(button.dataset.icon as IconName));
  button.title = button.getAttribute("aria-label") ?? "";
}

const map = new NewsMap(byId("map", HTMLDivElement), isDark(), selectCountry);
const timeline = new Timeline(byId("timeline", HTMLDivElement), (range) => {
  state.range = range;
  render();
});
const feed = new Feed(byId("feed", HTMLOListElement), {
  onSelect: selectCountry,
  onHover: (country) => map.highlight(country),
  english: (article) => (state.english ? state.translations.get(article.url) : undefined),
});
setUpDialogs(
  () => state,
  () =>
    visible().map((a) => ({
      ...a,
      titleEnglish: a.language === "English" ? a.title : (state.translations.get(a.url) ?? null),
    })),
);
setUpResize();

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
    render();
  },
);

el.search.addEventListener("submit", (event) => {
  event.preventDefault();
  const problem = keywordProblem(el.q.value);
  el.q.setCustomValidity(problem ?? "");
  if (problem) {
    el.q.reportValidity();
    return;
  }
  el.q.blur();
  state.country = null;
  search({ q: el.q.value.trim() });
});
el.q.addEventListener("input", () => el.q.setCustomValidity(""));
el.refresh.addEventListener("click", () => void load({ refresh: true, keep: true }));
el.country.addEventListener("change", () => selectCountry(el.country.value || null));
el.language.addEventListener("change", () => {
  state.language = el.language.value || null;
  render();
});
el.english.addEventListener("change", () => {
  state.english = el.english.checked;
  storage.set("english", state.english ? "1" : "0");
  if (state.data && !state.translating && current) void translate(state.data, current.signal);
  renderHeadlines();
});
el.sort.addEventListener("change", () => {
  state.sort = el.sort.value as Sort;
  render();
});

el.theme.addEventListener("click", () => {
  const theme = isDark() ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  storage.set("theme", theme);
  showTheme();
});
systemDark.addEventListener("change", showTheme);

el.fullscreen.hidden = !document.fullscreenEnabled;
el.fullscreen.addEventListener("click", () => {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen().catch(() => undefined);
});
document.addEventListener("fullscreenchange", showFullscreen);

el.toggleFeed.addEventListener("click", () => {
  const hidden = el.layout.classList.toggle("no-feed");
  const label = hidden ? "Show the article list" : "Hide the article list";
  el.toggleFeed.setAttribute("aria-expanded", String(!hidden));
  el.toggleFeed.setAttribute("aria-label", label);
  el.toggleFeed.title = label;
});

window.addEventListener("popstate", () => {
  Object.assign(state, fromAddress());
  void load();
});

setInterval(() => {
  if (document.hidden || !state.data) return;
  const now = Date.now();
  feed.refreshAges(now);
  renderSummary(visible(), now);
}, MINUTE);

showTheme();
showFullscreen();
void load();
