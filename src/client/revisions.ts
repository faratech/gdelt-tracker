import { reportPath, type NewsReport } from "../shared/reports.ts";
import { h } from "./dom.ts";

/** A passive read should never start inference or jump the reader to the top. */
export function watchReport(id: string, updated: number, notice: HTMLElement, signal: AbortSignal, refreshing = false): void {
  if (signal.aborted) return;
  let checking = false;
  const check = async () => {
    if (checking || document.hidden || signal.aborted) return;
    checking = true;
    try {
      const query = new URLSearchParams({ story: id, since: String(updated) });
      // A stalled connection must not keep the next check from running.
      const timeout = AbortSignal.timeout(8_000);
      const response = await fetch(`/api/report?${query}`, {
        signal: typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok || signal.aborted) return;
      const { report } = await response.json() as { report?: NewsReport };
      if (report?.id === id && report.updatedAt > updated && !signal.aborted) {
        const corrected = report.updates.some((u) => u.correction && u.at > updated);
        const link = h("a", { href: reportPath(report) }, corrected ? "Read the corrected edition →" : "Read the new edition →");
        notice.replaceChildren(corrected ? "A correction is available. " : "New reporting is available. ", link);
        stop();
      }
    } catch { /* Keep the current edition when the reader is offline. */ }
    finally { checking = false; }
  };
  const early = refreshing ? setTimeout(() => void check(), 25_000) : undefined;
  const timer = setInterval(() => void check(), 90_000);
  const stop = () => {
    clearTimeout(early);
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
    signal.removeEventListener("abort", stop);
  };
  document.addEventListener("visibilitychange", check);
  signal.addEventListener("abort", stop, { once: true });
}
