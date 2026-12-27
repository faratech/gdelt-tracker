import { reportPath } from "../shared/reports.ts";
import { SECTIONS } from "../shared/sections.ts";
import { addressOf } from "./address.ts";
import { byId, h, plural } from "./dom.ts";
import { REPORT_CHANGES, type EditionUpdate } from "./live.ts";
import { siteName } from "./parts.ts";
import { isSaved, showPreviews, type State } from "./state.ts";

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dated = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function detail(row: EditionUpdate): string {
  switch (row.kind) {
    case "published": return row.pending ? "New AI report" : "AI report";
    case "rewritten": return "AI report updated";
    case "new": return "New to feed";
    case "more": return `${plural(row.count, "report")} added`;
    case "revised": return "Coverage updated";
    case "lead": return row.section ? `${SECTIONS[row.section]} lead` : plural(row.count, "outlet");
    case "recent": return row.count === 1 && row.domain ? "" : plural(row.count, "report");
  }
}

function entry(state: State, row: EditionUpdate, today: string, expanded: boolean): HTMLLIElement {
  function time(at: number, title: string) {
    const date = new Date(at);
    const format = date.toDateString() === today ? clock : dated;
    return h("time", { dateTime: date.toISOString(), title: `${title} · ${date.toLocaleString()}` }, format.format(date));
  }
  const href = row.report ? reportPath(row.report) : addressOf(state, { story: row.id, title: row.title });
  const kind = detail(row);
  const observed = row.addedAt !== undefined && row.addedAt - row.at >= 60_000;
  const byline = expanded && observed;
  const source = row.domain && siteName(row.domain);
  const link = h("a", { href },
    h("span", { className: "update-meta" },
      time(row.addedAt ?? row.at, row.addedAt ? "Added to feed" : row.report ? "Published" : "Source seen"),
      kind && h("span", { className: "update-kind" }, kind),
      source && !byline && h("span", { className: "update-source", title: source }, source)),
    h("span", { className: "update-title", dir: "auto" }, row.title),
    byline && h("span", { className: "update-observed" },
      source && h("span", null, source), h("span", null, "Seen ", time(row.at, "Latest source seen"))));
  link.dataset.story = row.id;
  if (!row.report) link.dataset.go = "";
  return h("li", { className: row.pending ? "incoming" : "" }, link);
}

/** A small, independently rendered view. Source arrivals never rebuild the
 * main list or move the reader away from an article they're looking at. */
export class LiveUpdates {
  private readonly state: State;
  private readonly panel = byId("live-updates", HTMLElement);
  private readonly rail = byId("right-rail", HTMLDivElement);
  private readonly slot = byId("updates-slot", HTMLDivElement);
  private readonly open = byId("show-updates", HTMLButtonElement);
  private readonly latest = byId("live-latest", HTMLSpanElement);
  private readonly notice = byId("new-articles", HTMLButtonElement);
  private readonly announcement = byId("live-announcement", HTMLSpanElement);
  private readonly list = byId("live-headlines", HTMLOListElement);
  private readonly dialog = byId("updates-dialog", HTMLDialogElement);
  private readonly all = byId("all-updates", HTMLOListElement);
  private readonly apply = byId("apply-updates", HTMLButtonElement);
  private readonly mobile = matchMedia("(max-width: 900px)");
  private label = "";
  private signature = "";

  constructor(state: State) {
    this.state = state;
    this.mobile.addEventListener("change", () => this.render());
    this.open.addEventListener("click", () => {
      this.fill(this.all, state.updates ?? []);
      this.dialog.showModal();
      this.dialog.scrollTop = 0;
    });
    this.all.addEventListener("click", (e) => {
      if (e.target instanceof Element && e.target.closest("a") && !e.metaKey && !e.ctrlKey && !e.shiftKey) this.dialog.close();
    });
    this.apply.addEventListener("click", () => {
      this.dialog.close();
      this.notice.click();
    });
    byId("view-countries", HTMLButtonElement).addEventListener("click", () => byId("expand", HTMLButtonElement).click());
  }

  waiting(label: string): void {
    this.label = label;
    this.render();
  }

  render(): void {
    const { state, label } = this;
    const rows = state.updates;
    const active = state.view === "home" && !isSaved(state) && !state.reading && !state.globe && !state.country &&
      !state.language && !state.window && state.at === null && !!rows?.length;
    document.body.classList.toggle("has-live", active);
    this.panel.hidden = !active;
    this.notice.hidden = !label || (label === REPORT_CHANGES && !showPreviews(state));
    if (!active) {
      if (this.dialog.open) this.dialog.close();
      if (this.notice.parentElement !== this.slot) this.slot.append(this.notice);
      this.notice.removeAttribute("aria-label");
      this.notice.removeAttribute("title");
      this.notice.textContent = label;
      this.signature = "";
      return;
    }

    const host = this.mobile.matches ? this.slot : this.rail;
    if (this.panel.parentElement !== host) host.prepend(this.panel);
    if (this.notice.parentElement !== this.open.parentElement) this.open.before(this.notice);
    const signature = JSON.stringify([state.tab, label, rows]);
    if (this.signature === signature) return;
    this.signature = signature;
    const pending = rows.filter((row) => row.pending).length;
    const section = state.tab === "top" || state.tab === "saved" ? "Top stories" : SECTIONS[state.tab];
    this.open.setAttribute("aria-label", `View all live updates for ${section}`);
    this.latest.textContent = rows[0]!.title;
    const refresh = `Refresh ${section.toLowerCase()}` + (pending ? ` with ${plural(pending, "update")}` : "");
    this.notice.title = refresh;
    this.notice.setAttribute("aria-label", refresh);
    this.notice.textContent = pending ? `Refresh · ${pending}` : "Refresh";
    const message = pending ? `${plural(pending, "update")} available. ${rows[0]!.title}` : "";
    if (this.announcement.textContent !== message) this.announcement.textContent = message;
    this.apply.hidden = !label;
    this.apply.textContent = refresh;
    byId("updates-description", HTMLParagraphElement).textContent =
      pending ? `${section} · Changes to your feed appear first. Times are local.` :
        `${section} · ${state.newsDesk ? "Latest coverage and AI articles" : "Latest coverage"} in your local time.`;
    this.fill(this.list, rows.slice(0, 4));
    if (this.dialog.open) this.fill(this.all, rows);
  }

  private fill(list: HTMLOListElement, rows: EditionUpdate[]): void {
    const focused = document.activeElement;
    const id = focused instanceof HTMLAnchorElement && list.contains(focused) ? focused.dataset.story : null;
    const today = new Date().toDateString();
    list.replaceChildren(...rows.map((row) => entry(this.state, row, today, list === this.all)));
    if (id) {
      const replacement = Array.from(list.querySelectorAll("a")).find((a) => a.dataset.story === id && a.offsetHeight);
      const fallback = this.dialog.open ? this.dialog.querySelector<HTMLButtonElement>("[data-close]") : this.open;
      (replacement ?? fallback)?.focus({ preventScroll: true });
    }
  }
}
