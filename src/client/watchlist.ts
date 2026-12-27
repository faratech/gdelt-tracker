import { keywordProblem, queryKey, type SearchQuery } from "../shared/query.ts";
import { filterLabel } from "../shared/search.ts";
import { TIMESPANS } from "../shared/time.ts";
import { toast } from "./dialogs.ts";
import { byId, h, plural } from "./dom.ts";
import { icon } from "./icons.ts";
import { MAX_SAVED, type Saved, type SavedSearches } from "./saved.ts";

export const isAlert = (item: Saved): boolean => !item.query.range && item.threshold > 0 && (item.fresh ?? 0) >= item.threshold;

/** The browser asks for new counts and applies thresholds locally. */
export function setUpWatchlist(saved: SavedSearches, search: (query: SearchQuery) => void, advanced: () => void) {
  const dialog = byId("watch-dialog", HTMLDialogElement);
  const content = byId("watch-content", HTMLDivElement);
  const badge = byId("alerts", HTMLElement);
  const list = h("ul", { className: "watches" });
  const notice = h("p", { className: "helper", role: "status" });
  const topic = h("input", { id: "watch-term", placeholder: "Topic or name", maxLength: 200, required: true });
  const form = h("form", { className: "watch-form" }, h("label", { className: "field" }, "Track a topic", topic),
    h("button", { className: "solid", type: "submit" }, "Add"));
  const build = h("button", { type: "button", className: "link" }, "Build a filtered search");
  build.onclick = () => { dialog.close(); advanced(); };
  content.append(form, h("p", { className: "helper" }, "Quick tracking uses the last 24 hours. ", build, " for more options."), list, notice,
    h("p", { className: "helper" }, "Rolling searches check the archive every two minutes while this page is visible. Fixed dates have no alerts. Settings stay in this browser."));
  const track = (q: string): boolean => {
    const query: SearchQuery = { q, country: null, timespan: "24h" };
    if (saved.find(query)) {
      notice.textContent = "Already on your watchlist.";
      return true;
    }
    if (!saved.toggle(query, Date.now())) {
      notice.textContent = `Your watchlist has reached ${MAX_SAVED} searches. Remove one to add another.`;
      return false;
    }
    notice.textContent = `Watching ${q}. New reports will count from now on.`;
    return true;
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const q = topic.value.trim();
    const error = keywordProblem(q);
    if (error) {
      notice.textContent = error;
      topic.focus();
    } else if (track(q)) topic.value = "";
  };

  const row = (item: Saved): HTMLLIElement => {
    const { query, fresh, threshold } = item;
    const heading = h("button", { className: "watch-link", type: "button", dir: "auto" }, query.q);
    heading.onclick = () => {
      dialog.close();
      search(query);
    };
    const remove = h("button", { type: "button", className: "plain", title: "Remove from watchlist" }, icon("close"));
    remove.setAttribute("aria-label", `Remove ${query.q} from watchlist`);
    remove.onclick = () => {
      if (saved.find(query)) saved.toggle(query, 0);
      notice.textContent = `Removed ${query.q}.`;
      topic.focus();
    };
    const choice = h("select", null, ...[0, 1, 3, 5, 10, 25, 50].map((n) => h("option", { value: String(n) }, n ? plural(n, "report") : "Off")));
    choice.value = String(threshold);
    choice.setAttribute("aria-label", `Alert after this many reports for ${query.q}`);
    choice.onchange = () => {
      saved.setThreshold(item, Number(choice.value));
      notice.textContent = item.threshold ? `Alert after ${plural(item.threshold, "new report")} for ${query.q}.` : "Alerts off for this search.";
    };
    const scope = [query.country?.name, filterLabel(query), query.range ? "" : TIMESPANS[query.timespan].description].filter(Boolean).join(" · ");
    const count = h("span", { className: isAlert(item) ? "watch-count active" : "watch-count" },
      query.range ? "Fixed dates" : fresh === null ? "Count unavailable" : `${fresh.toLocaleString()} new`);
    const li = h("li", null, h("div", { className: "watch-name" }, heading, h("p", { className: "caption" }, scope), count),
      !query.range && h("label", { className: "field" }, "Alert after", choice), remove);
    li.dataset.watch = queryKey(query);
    return li;
  };

  let alerted = new Set<string>();
  const update = () => {
    const all = saved.all();
    const triggered = all.filter(isAlert);
    badge.hidden = !triggered.length;
    badge.textContent = String(triggered.length);
    badge.setAttribute("aria-label", plural(triggered.length, "alert"));
    const newAlert = triggered.find((item) => !alerted.has(queryKey(item.query)));
    if (newAlert && !dialog.open && !document.hidden) toast(`Watchlist · ${newAlert.query.q} · ${newAlert.fresh} new`);
    alerted = new Set(triggered.map((s) => queryKey(s.query)));
    if (!dialog.open) return;
    const active = document.activeElement;
    const key = active?.closest<HTMLElement>("[data-watch]")?.dataset.watch;
    const control = active?.matches("select") ? "select" : active?.matches(".watch-link") ? ".watch-link" : ".plain";
    list.replaceChildren(...all.map(row));
    if (key) {
      const item = Array.from(list.children).find((li) => (li as HTMLElement).dataset.watch === key);
      (item?.querySelector<HTMLElement>(control) ?? topic).focus({ preventScroll: true });
    }
    if (!all.length) list.append(h("li", { className: "helper" }, "No searches saved. Add a topic here or save a search from its results."));
  };
  byId("watchlist", HTMLButtonElement).onclick = () => {
    notice.textContent = "";
    dialog.showModal();
    update();
    void saved.count();
  };
  return { update, track };
}
