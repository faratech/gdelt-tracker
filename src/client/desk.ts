import type { ServiceStatus } from "../shared/types.ts";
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

// Announce newly published editions without moving the reader's place.
// The status endpoint contains only public counts and timestamps.
// Keep the active category visible in the horizontal mobile navigation.
const sections = document.querySelector<HTMLElement>(".desk-sections");
const selectedSection = sections?.querySelector<HTMLElement>("[aria-current]");
if (sections && selectedSection) {
  sections.scrollLeft = selectedSection.getBoundingClientRect().left - sections.getBoundingClientRect().left
    - (sections.clientWidth - selectedSection.offsetWidth) / 2;
}

const board = document.querySelector<HTMLElement>(".desk-coverage");
const refresh = board?.querySelector("a");
if (board && refresh) {
  const check = async () => {
    if (document.hidden) return;
    try {
      const response = await fetch("/api/status", { signal: AbortSignal.timeout(8000) });
      if (!response.ok) return;
      const { newsDeskCoverage: live } = await response.json() as ServiceStatus;
      if (live && (Math.max(live.latest, live.picks?.latest ?? 0) > Number(board.dataset.latest) ||
        live.published > Number(board.dataset.count) || (live.picks?.published ?? 0) > Number(board.dataset.picks))) {
        refresh.hidden = false;
        clearInterval(timer);
        document.removeEventListener("visibilitychange", check);
      }
    } catch { /* Keep the current edition available offline. */ }
  };
  const timer = setInterval(() => void check(), 60_000);
  document.addEventListener("visibilitychange", check);
}
