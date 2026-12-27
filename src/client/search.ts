import { COUNTRIES, findCountry } from "../shared/countries.ts";
import { keywordProblem, type SearchQuery } from "../shared/query.ts";
import { buildKeywords, searchFilters, utcDay } from "../shared/search.ts";
import { DAY, DEFAULT_TIMESPAN, formatAge, isTimespan, MINUTE, TIMESPANS } from "../shared/time.ts";
import type { ServiceStatus } from "../shared/types.ts";
import { byId, h, storage } from "./dom.ts";
import type { State } from "./state.ts";

const input = (id: string) => byId(id, HTMLInputElement);
const button = (id: string) => byId(id, HTMLButtonElement);

export function setUpSearch(state: State, search: (query: SearchQuery) => void, regroup: () => void, onSummaries: (available: boolean, local: boolean, router: boolean, desk: boolean) => void) {
  const advanced = byId("advanced-dialog", HTMLDialogElement);
  const builder = byId("builder", HTMLFormElement);
  const period = byId("search-period", HTMLSelectElement);
  const hint = byId("archive-hint", HTMLParagraphElement);
  const error = byId("builder-error", HTMLParagraphElement);
  const from = input("from");
  const to = input("to");
  const domain = input("domain");
  const language = input("source-language");
  const selectCountry = input("source-country");
  let status: ServiceStatus | null = null;
  period.append(...Object.entries(TIMESPANS).map(([value, t]) => h("option", { value, defaultSelected: value === DEFAULT_TIMESPAN }, t.description.replace(/^l/, "L"))),
    h("option", { value: "custom" }, "Custom dates"));
  const choices = (id: string, values: string[]) => byId(id, HTMLDataListElement).replaceChildren(
    ...[...new Set(values.filter(Boolean))].sort().map((value) => h("option", { value })));
  choices("country-options", COUNTRIES.map((c) => c.name));

  function refreshDates(): void {
    const custom = period.value === "custom";
    for (const label of builder.querySelectorAll<HTMLElement>(".date-field")) label.hidden = !custom;
    from.required = to.required = custom;
    from.disabled = to.disabled = !custom;
    const today = utcDay(Date.now());
    from.max = to.max = today;
    const available = status?.retentionDays;
    from.min = to.min = available ? utcDay(Date.now() - available * DAY) : "";
    if (custom && !from.value) from.value = today;
    if (custom && !to.value) to.value = today;
    hint.textContent = status?.mode === "search"
      ? "The archive is disabled. Use a rolling period without a domain or language."
      : `Dates, domain and language search the archive, including recent article text matches where available.${available ? ` Available from ${from.min} UTC, subject to coverage.` : ""}`;
  }

  function open(blank = false): void {
    byId("suggest", HTMLElement).hidden = true;
    builder.reset();
    const articles = state.data?.articles ?? [];
    choices("domain-options", articles.map((a) => a.domain));
    choices("language-options", ["English", "Arabic", "Spanish", "French", "German", "Portuguese", "Chinese", "Japanese", ...articles.map((a) => a.language)]);
    if (!blank) {
      input("required").value = input("q").value;
      selectCountry.value = state.country ?? "";
      if (state.view === "search") {
        const query = state.query;
        period.value = query.range ? "custom" : query.timespan;
        from.value = query.range?.from ?? "";
        to.value = query.range?.to ?? "";
        domain.value = query.domain ?? "";
        language.value = query.language ?? state.language ?? "";
      }
    }
    refreshDates();
    advanced.showModal();
    input("required").focus();
  }

  builder.addEventListener("reset", () => {
    error.hidden = true;
    // A native reset event fires before the fields regain their defaults.
    setTimeout(refreshDates, 0);
  });
  period.addEventListener("change", refreshDates);
  builder.addEventListener("submit", (event) => {
    event.preventDefault();
    const problem = (message: string): void => {
      error.textContent = message;
      error.hidden = false;
    };
    const q = buildKeywords(input("required").value, input("phrase").value, input("any").value, input("exclude").value);
    const issue = keywordProblem(q);
    if (issue) return problem(issue);
    const country = findCountry(selectCountry.value);
    if (selectCountry.value.trim() && !country) return problem("Choose a country from the list or clear the country field.");
    const fields = new URLSearchParams({ domain: domain.value, language: language.value });
    if (period.value === "custom") {
      fields.set("from", from.value);
      fields.set("to", to.value);
    }
    const filters = searchFilters(fields);
    if (typeof filters === "string") return problem(filters);
    if (status?.mode === "search" && Object.keys(filters).length) return problem("These filters require an enabled news archive.");
    advanced.close();
    search({ q, ...filters, timespan: isTimespan(period.value) ? period.value : DEFAULT_TIMESPAN, country: country ?? null });
  });
  button("advanced").addEventListener("click", () => open());
  byId("query-info", HTMLElement).addEventListener("click", () => open());

  const filters = byId("filters", HTMLDivElement);
  const filterDialog = byId("filters-dialog", HTMLDialogElement);
  const toggle = button("filters-toggle");
  const small = matchMedia("(max-width: 900px)");
  const placeFilters = () => {
    if (filterDialog.open) filterDialog.close();
    byId(small.matches ? "drawer" : "filter-slot", HTMLDivElement).append(filters);
    const preference = storage.get("filters-open");
    filters.hidden = !small.matches && (preference === "0" || (preference === null && !new URLSearchParams(location.search).has("q")));
    toggle.setAttribute("aria-expanded", String(!filters.hidden));
  };
  placeFilters();
  small.addEventListener("change", placeFilters);
  const filterTime = button("filter-time");
  button("phone-filters").addEventListener("click", () => {
    filterTime.disabled = button("range-time").disabled;
    filterTime.setAttribute("aria-pressed", String(!!state.window));
    filterDialog.showModal();
  });
  filterTime.addEventListener("click", () => {
    filterDialog.close();
    button("range-time").click();
  });
  button("edit-search").addEventListener("click", () => {
    filterDialog.close();
    open();
  });
  toggle.addEventListener("click", () => {
    filters.hidden = !filters.hidden;
    toggle.setAttribute("aria-expanded", String(!filters.hidden));
    storage.set("filters-open", filters.hidden ? "0" : "1");
  });
  input("group-languages").addEventListener("change", () => {
    state.groupLanguages = input("group-languages").checked;
    storage.set("group-languages", state.groupLanguages ? "1" : "0");
    regroup();
  });

  const freshness = button("freshness");
  const info = byId("status-dialog", HTMLDialogElement);
  const details = byId("data-status", HTMLDivElement);
  const stamp = (ms: number | null) => ms === null ? "Waiting for data" : new Date(ms).toLocaleString();
  const refresh = async () => {
    try {
      const response = await fetch("/api/status", { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error();
      status = await response.json() as ServiceStatus;
    } catch {
      freshness.textContent = "Status unavailable";
      freshness.title = "Data status unavailable";
      freshness.setAttribute("aria-label", freshness.title);
      freshness.dataset.state = "offline";
      details.textContent = "Could not contact the server. Try again in a moment.";
      return;
    }
    const { mode, retentionDays, checkedAt, coveredFrom, latestFile, translations } = status;
    const lagging = latestFile && Date.now() - latestFile > 60 * MINUTE;
    freshness.dataset.state = mode === "archive" && (!latestFile || lagging) ? "delayed" : mode;
    freshness.textContent = mode === "sample" ? "Sample data" : mode === "search" ? "Search only"
      : !latestFile ? "Loading archive" : (lagging ? "Delayed" : "Live") + " · " + formatAge(latestFile, Date.now()).toLowerCase();
    freshness.title = "Data status · " + freshness.textContent;
    freshness.setAttribute("aria-label", freshness.title);
    const entries = mode === "archive" ? [
      ["Latest file", stamp(latestFile)], ["Last check", stamp(checkedAt)], ["Continuous coverage from", stamp(coveredFrom)],
      ["Archive retention", `${retentionDays} days`],
    ] : [];
    entries.push(["Translation", translations ? "Available" : "Off"]);
    entries.push(["AI summaries", status.openRouterSummaries ? "OpenRouter · free" : status.localSummaries ? "On this server" : status.summaries ? "On request" : "Off"]);
    if (status.newsDesk) entries.push(["News desk", "Full articles and developing coverage"]);
    onSummaries(status.summaries, !!status.localSummaries, !!status.openRouterSummaries, !!status.newsDesk);
    details.replaceChildren(h("p", null, mode === "sample" ? "Recorded earthquake coverage. Dates are shifted to the current week."
      : mode === "search" ? "The archive is off. Searches use GDELT directly."
      : "GDELT publishes in 15-minute intervals. Files can arrive late. Times below are local."),
      h("dl", { className: "measurements" }, ...entries.flatMap(([label, value]) => [h("dt", null, label), h("dd", null, value)])));
    if (advanced.open) refreshDates();
  };
  freshness.addEventListener("click", () => {
    info.showModal();
    void refresh();
  });
  void refresh();
  setInterval(() => { if (!document.hidden) void refresh(); }, 2 * MINUTE);
  return { open };
}
