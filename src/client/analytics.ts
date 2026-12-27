import { timeline, type Breakdown, type Coverage } from "../shared/coverage.ts";
import { byId, h, plural, storage } from "./dom.ts";
import { icon } from "./icons.ts";
import { downloadReport, methodology, sourceLink, surgeRule, utc, type Snapshot } from "./report.ts";
import type { SavedSearches } from "./saved.ts";

const key = "hidden-widgets";
const stamp = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const time = (ms: number) => stamp.format(ms);

function totals(s: Coverage) {
  return h("dl", { className: "totals" }, ...(["Reports", "Publishers", "Countries", "Languages"] as const)
    .map((label, i) => h("div", null, h("dt", null, label),
      h("dd", null, [s.reports, s.outlets, s.countries, s.languages][i]?.toLocaleString()))));
}

function trend(bins: Coverage["timeline"], scale?: number) {
  const peak = scale ?? Math.max(1, ...bins.map((b) => b.reports));
  const graph = h("div", { className: "columns" });
  const output = h("output", { className: "caption" });
  const peakAt = bins.reduce((best, b, i) => b.reports > bins[best]!.reports ? i : best, 0);
  let selected = peakAt;
  const shift = (by: -1 | 1) => {
    const label = by === -1 ? "Previous interval" : "Next interval";
    const button = h("button", { type: "button", className: "plain", title: label }, icon(by === -1 ? "left" : "right"));
    button.setAttribute("aria-label", label);
    button.onclick = () => show((selected + by + bins.length) % bins.length);
    return button;
  };
  const show = (index: number) => {
    selected = index;
    for (const [i, button] of [...graph.querySelectorAll("button")].entries()) {
      button.tabIndex = i === index ? 0 : -1;
      button.setAttribute("aria-pressed", String(i === index));
    }
    output.value = bins[index] ? graph.children[index]?.getAttribute("aria-label") ?? "" : "";
  };
  bins.forEach((bin, i) => {
    const fill = h("span", null);
    fill.style.height = `${bin.reports ? Math.max(3, bin.reports * 100 / peak) : 0}%`;
    const label = `${time(bin.from)} – ${time(bin.to)} · ${plural(bin.reports, "report")} · ${plural(bin.outlets, "publisher")}`;
    const column = h("button", { title: label, type: "button" }, fill);
    column.setAttribute("aria-label", label);
    column.onclick = column.onfocus = () => show(i);
    column.onpointerenter = (e) => { if (e.pointerType === "mouse" && !graph.contains(document.activeElement)) show(i); };
    column.onkeydown = (e) => {
      const index = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? bins.length - 1 : null;
      if (index === null) return;
      e.preventDefault();
      (graph.children[index] as HTMLElement | undefined)?.focus();
    };
    graph.append(column);
  });
  show(peakAt);
  return h("div", { className: "trend" }, graph, h("div", { className: "time-axis caption" },
    h("span", null, time(bins[0]!.from)), h("span", null, time(bins.at(-1)!.to))),
    h("div", { className: "trend-readout" }, shift(-1), output, shift(1)));
}

function ranked(rows: Breakdown[], total: number) {
  if (!rows.length) return h("p", { className: "caption" }, "No information for this selection.");
  const list = h("ol", { className: "breakdown" });
  const more = h("button", { className: "link", type: "button" });
  const fill = (count: number) => {
    list.replaceChildren(...rows.slice(0, count).map((row) => {
      const bar = h("span", { className: "share-fill" });
      bar.style.width = `${100 * row.reports / rows[0]!.reports}%`;
      return h("li", null, h("span", { dir: "auto" }, row.name), h("span", { className: "share-bar" }, bar),
        h("b", null, row.reports.toLocaleString()), h("span", { className: "caption" }, `${(100 * row.reports / total).toFixed(1)}%`));
    }));
    more.hidden = rows.length <= 6;
    more.textContent = count >= rows.length ? "Show fewer" : `Show all ${rows.length}`;
    more.onclick = () => fill(count >= rows.length ? 6 : rows.length);
  };
  fill(6);
  return h("div", null, list, more);
}

function compare({ stats, articles, shown }: Snapshot) {
  const kind = h("select", { id: "compare-kind" },
    h("option", { value: "country", disabled: stats.countries < 2 }, "Countries"),
    h("option", { value: "domain", disabled: stats.outlets < 2 }, "Publishers"));
  const pane = h("div", { className: "comparison" });
  if (stats.countries < 2 && stats.outlets < 2) {
    return h("p", { className: "caption" }, "Choose a broader set of results to compare two countries or publishers.");
  }
  kind.value = stats.countries < 2 || (storage.get("compare") === "domain" && stats.outlets >= 2) ? "domain" : "country";
  const build = () => {
    const field = kind.value === "country" ? "country" : "domain";
    const groups = field === "country" ? stats.byCountry : stats.byPublisher;
    const parts = [0, 1].map((i) => {
      const choice = h("select", { id: `compare-${i}` }, ...groups.map(({ name }) => h("option", { value: name }, name)));
      choice.selectedIndex = i;
      const result = h("div", { className: "compare-result" });
      const label = (field === "country" ? "Country" : "Publisher") + (i === 0 ? " A" : " B");
      return { choice, result, column: h("div", null, h("label", { className: "field" }, label, choice), result) };
    });
    const render = () => {
      const pair = parts.map(({ choice, result }) => {
        const item = groups[choice.selectedIndex]!;
        const reports = articles.filter((a) => a[field] === item.name);
        return { result, item, bins: timeline(reports, stats.period), source: reports[0]! };
      });
      const scale = Math.max(1, ...pair.flatMap((p) => p.bins.map((b) => b.reports)));
      for (const { result, item, bins, source } of pair) {
        const facts = [field === "country" && plural(item.outlets, "publisher"), plural(item.languages, "language")].filter(Boolean).join(" · ");
        result.replaceChildren(h("strong", null, plural(item.reports, "report")), h("p", { className: "caption" }, facts),
          h("p", { className: "caption" }, `First seen · ${item.first === null ? "Unknown" : time(item.first)}`), trend(bins, scale),
          h("p", { className: "caption" }, `Latest · ${source.domain}`), sourceLink(source, shown.get(source.url) ?? source.title));
      }
    };
    for (const [i, { choice }] of parts.entries()) {
      let prior = choice.selectedIndex;
      choice.onchange = () => {
        const other = parts[1 - i]!.choice;
        if (other.selectedIndex === choice.selectedIndex) other.selectedIndex = prior;
        prior = choice.selectedIndex;
        render();
      };
      choice.onfocus = () => { prior = choice.selectedIndex; };
    }
    pane.replaceChildren(...parts.map((p) => p.column));
    render();
  };
  kind.onchange = () => {
    storage.set("compare", kind.value);
    build();
  };
  build();
  return h("div", null, h("label", { className: "field" }, "Compare by", kind), pane);
}

function entities({ stats }: Snapshot, saved: SavedSearches, track: (q: string) => boolean) {
  const list = h("ul", { className: "names" });
  const notice = h("p", { className: "caption", role: "status" });
  for (const entity of stats.entities.slice(0, 10)) {
    const q = `"${entity.name}"`;
    const existing = saved.find({ q, timespan: "24h", country: null });
    const button = h("button", { type: "button", disabled: !!existing }, existing ? "Tracking" : "Track");
    button.setAttribute("aria-label", `Track ${entity.name}`);
    button.onclick = () => {
      if (track(q)) {
        button.disabled = true;
        button.textContent = "Tracking";
        notice.textContent = `${entity.name} is now on your watchlist.`;
      } else notice.textContent = "Your watchlist is full. Remove a topic to track another.";
    };
    list.append(h("li", null, h("div", null, h("b", { dir: "auto" }, entity.name),
      h("p", { className: "caption" }, `${plural(entity.reports, "report")} · ${plural(entity.outlets, "publisher")}`)), button));
  }
  return h("div", null, h("p", { className: "caption" }, list.children.length ?
    "Estimated from repeated capitalized names in the headlines. Track an exact phrase for the last 24 hours." :
    "No repeated names detected in these headlines."), list, notice);
}

function breaking({ sufficient, surges, shown }: Snapshot) {
  if (!sufficient) return h("p", { className: "caption" }, "Select at least two hours of coverage to compare the final hour with the previous one.");
  return h("div", null, h("p", { className: "caption" }, surgeRule), !surges.length && h("p", { className: "helper" }, "No stories met this threshold."),
    h("ul", { className: "surges" }, ...surges.slice(0, 10).map((s) => h("li", null,
      sourceLink(s.source, shown.get(s.source.url) ?? s.source.title),
      h("p", { className: "caption" }, `${s.recent} new publishers in the final hour, up from ${s.previous} · ${plural(s.countries, "country", "countries")}`)))));
}

export function setUpAnalytics(capture: () => Snapshot, saved: SavedSearches, track: (q: string) => boolean) {
  const dialog = byId("analysis-dialog", HTMLDialogElement);
  const content = byId("analysis-content", HTMLDivElement);
  dialog.addEventListener("close", () => content.replaceChildren());
  byId("analytics", HTMLButtonElement).onclick = () => {
    const data = capture();
    const { stats } = data;
    const heading = h("p", { className: "analysis-subject", dir: "auto" }, data.title);
    if (!stats.reports) {
      content.replaceChildren(heading, h("p", { className: "helper" }, "No reports to analyze. Try a different period or clear the filters."));
      dialog.showModal();
      return;
    }
    const save = h("button", { type: "button", className: "solid", id: "report" }, icon("download"), "Download report");
    save.onclick = () => downloadReport(data);
    const options = h("div", { className: "widget-options" });
    const settings = h("details", { className: "widgets" }, h("summary", null, "Customize"), options);
    const panels = h("div", { className: "dashboard" });
    const hidden = new Set((storage.get(key) ?? "").split(",").filter(Boolean));
    function widget(id: string, title: string, draw: () => HTMLElement, wide = false) {
      const check = h("input", { type: "checkbox", checked: !hidden.has(id) });
      const section = h("section", { className: wide ? "wide" : "", id: `widget-${id}`, hidden: !check.checked }, h("h3", null, title));
      if (check.checked) section.append(draw());
      check.onchange = () => {
        section.hidden = !check.checked;
        if (check.checked && section.childElementCount === 1) section.append(draw());
        if (check.checked) hidden.delete(id);
        else hidden.add(id);
        storage.set(key, [...hidden].join(","));
      };
      options.append(h("label", null, check, title));
      panels.append(section);
    }
    widget("trend", "Reports over time", () => trend(stats.timeline), true);
    widget("countries", "Publisher countries", () => ranked(stats.byCountry, stats.reports));
    widget("publishers", "Publishers", () => ranked(stats.byPublisher, stats.reports));
    widget("compare", "Compare coverage", () => compare(data), true);
    widget("names", "Names to track", () => entities(data, saved, track));
    widget("surges", "Breaking coverage", () => breaking(data));
    widget("languages", "Languages", () => ranked(stats.byLanguage, stats.reports), true);
    content.replaceChildren(heading, h("p", { className: "caption" }, [data.filters, `${utc(stats.period.from)} – ${utc(stats.period.to)}`].filter(Boolean).join(" · ")),
      h("p", { className: "caption" }, data.notices), h("div", { className: "analysis-controls" }, save, settings), totals(stats),
      panels, h("p", { className: "helper" }, `${methodology} Charts use local time. The report uses UTC and includes every section.`));
    dialog.showModal();
    content.scrollTop = 0;
  };
}
