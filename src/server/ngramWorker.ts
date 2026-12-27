import { statfsSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { MINUTE } from "../shared/time.ts";
import { GramFeed } from "./ngramFeed.ts";
import { GRAM_WINDOW, GramIndex } from "./ngramIndex.ts";
import { gunzipSync } from "node:zlib";
import { outletMap } from "./updater.ts";
import { Store } from "./store.ts";

const archive = workerData as string;
const store = new Store(archive, false, true);
const index = new GramIndex(archive);
const cached = store.note("outlets");
const feed = new GramFeed(index, undefined, cached ? outletMap(gunzipSync(cached)) : undefined);
let ready = false, changed = false, last = 0;

async function refresh(): Promise<void> {
  let delay = MINUTE;
  try {
    const now = Date.now();
    if (index.expire(now)) changed = true;
    // Publish the warm cache immediately. Coalesce partial backfills.
    if (!ready || (changed && now - last >= MINUTE)) {
      parentPort?.postMessage(index.news());
      ready = true;
      changed = false;
      last = now;
    }
    const space = statfsSync(archive);
    if (space.bavail * space.bsize >= 2 * 1024 ** 3) {
      const result = await feed.step(store.articleFiles(now - GRAM_WINDOW), now);
      if (result !== "idle") delay = result === "added" ? 1000 : 3000;
      if (result === "added") changed = true;
      if (changed && (!last || now - last >= MINUTE || result === "idle")) {
        parentPort?.postMessage(index.news());
        changed = false;
        last = Date.now();
      }
    }
  } catch (error) {
    console.warn("A GDELT Web NGrams batch was skipped.", error instanceof Error ? error.name : "Error");
    delay = 5000;
  }
  setTimeout(() => void refresh(), delay);
}
void refresh();
