import { watchReport } from "./revisions.ts";

const entry = document.querySelector<HTMLElement>("[data-report]");
const notice = document.getElementById("revisions");
const nativeShare = typeof navigator.share === "function";
const share = document.getElementById("share-report");

if (entry?.dataset.report && notice) {
  const controller = new AbortController();
  watchReport(entry.dataset.report, Number(entry.dataset.updated), notice, controller.signal);
  window.addEventListener("pagehide", (e) => { if (!e.persisted) controller.abort(); });
}

if (share && (nativeShare || navigator.clipboard)) {
  share.hidden = false;
  share.textContent = nativeShare ? "Share" : "Copy link";
  share.onclick = async () => {
    const url = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ?? location.href;
    try {
      if (nativeShare) return await navigator.share({ title: document.title, url });
      await navigator.clipboard.writeText(url);
      share.textContent = "Link copied";
      setTimeout(() => { share.textContent = "Copy link"; }, 3000);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) window.prompt("Copy article link", url);
    }
  };
}
