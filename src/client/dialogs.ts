import { TIMESPANS } from "../shared/time.ts";
import { filterLabel } from "../shared/search.ts";
import { downloadReport, type Snapshot } from "./report.ts";
import { byId, h, plural } from "./dom.ts";
import { download, fileName, toCsv, toJson, type ExportedArticle } from "./export.ts";
import type { State } from "./state.ts";

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function toast(message: string): void {
  const element = byId("toast", HTMLDivElement);
  element.textContent = message;
  element.classList.add("is-shown");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove("is-shown"), 4000);
}

/** Native dialogs provide Escape and focus handling. */
export function setUpDialogs(getState: () => State, capture: () => Snapshot, getArticles: () => ExportedArticle[]): void {
  const share = byId("share-dialog", HTMLDialogElement);
  const help = byId("help-dialog", HTMLDialogElement);

  for (const dialog of document.querySelectorAll("dialog")) {
    for (const control of dialog.querySelectorAll("[data-close]")) control.addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      const inside =
        event.clientX >= box.left && event.clientX <= box.right &&
        event.clientY >= box.top && event.clientY <= box.bottom;
      if (!inside) dialog.close();
    });
  }

  const link = byId("share-link", HTMLInputElement);
  const device = byId("share-device", HTMLButtonElement);
  const csv = byId("export-csv", HTMLButtonElement);
  const json = byId("export-json", HTMLButtonElement);
  const report = byId("export-report", HTMLButtonElement);
  let articles: ExportedArticle[] = [];
  let analysis: Snapshot | null = null;
  share.addEventListener("close", () => {
    analysis = null;
    articles = [];
  });

  byId("help", HTMLButtonElement).addEventListener("click", () => help.showModal());
  byId("about", HTMLButtonElement).onclick = () => byId("about-dialog", HTMLDialogElement).showModal();
  byId("share", HTMLButtonElement).addEventListener("click", () => {
    const { query, country, view } = getState();
    analysis = capture();
    link.value = analysis.url;
    const about = view === "home" || getState().reading ? analysis.title : `News about ${query.q}`;
    const when = view === "search" && !query.range ? TIMESPANS[query.timespan].description : "";
    const text = [about, country, when, view === "search" && filterLabel(query)].filter(Boolean).join(" · ");
    byId("share-links", HTMLParagraphElement).replaceChildren(...shareLinks(link.value, text));

    // Use the same canonical link and title as the explicit copy action.
    // Native sharing only starts on a second, intentional tap.
    const data = { title: text, url: link.value };
    device.hidden = typeof navigator.share !== "function" || (typeof navigator.canShare === "function" && !navigator.canShare(data));
    device.onclick = async () => {
      try {
        await navigator.share(data);
        share.close();
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          device.hidden = true;
          link.select();
        }
      }
    };
    articles = getArticles();
    const count = articles.length;
    byId("export-title", HTMLHeadingElement).textContent =
      count === 0 ? "Nothing to download yet" : `Download ${plural(count, "article")}`;
    csv.disabled = json.disabled = report.disabled = count === 0;
    share.showModal();
  });

  byId("copy", HTMLButtonElement).addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(link.value);
      toast("Link copied");
      share.close();
    } catch {
      // Clipboard access needs HTTPS and permission; selecting always works.
      link.select();
      toast("Press Ctrl+C or Cmd+C to copy the selected link");
    }
  });

  const save = (extension: "csv" | "json"): void => {
    const { query, view, hours } = getState();
    const span = query.range ? `${query.range.from}-${query.range.to}` : query.timespan;
    const name = view === "home" ? fileName("top stories", `${hours}h`, extension) : fileName(query.q, span, extension);
    if (extension === "csv") download(name, "text/csv;charset=utf-8", toCsv(articles));
    else download(name, "application/json", toJson(articles));
    toast(`Downloaded ${name}`);
    share.close();
  };
  csv.addEventListener("click", () => save("csv"));
  json.addEventListener("click", () => save("json"));
  report.addEventListener("click", () => {
    if (analysis) downloadReport(analysis);
    share.close();
  });
}

function shareLinks(url: string, text: string): HTMLAnchorElement[] {
  const to = (base: string, params: Record<string, string>): string =>
    `${base}?${new URLSearchParams(params)}`;
  const mail = `mailto:?subject=${encodeURIComponent(text)}&body=${encodeURIComponent(url)}`;
  const targets: [string, string][] = [
    ["X", to("https://x.com/intent/post", { text, url })],
    ["Facebook", to("https://www.facebook.com/sharer/sharer.php", { u: url })],
    ["LinkedIn", to("https://www.linkedin.com/sharing/share-offsite/", { url })],
    ["Email", mail],
  ];
  return targets.map(([name, href]) =>
    h("a", { href, target: href === mail ? "" : "_blank", rel: "noopener noreferrer" }, name),
  );
}
