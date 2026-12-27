// Loads GDELT's article files on a thread of its own, as reading a week of them
// takes minutes and would hold up searches.
import { parentPort, workerData } from "node:worker_threads";
import type { Message } from "./archive.ts";
import { KnowledgeFeed } from "./knowledge.ts";
import { isDamaged, Store } from "./store.ts";
import { announcedFile, POLL_MS, Updater } from "./updater.ts";

const { path, days } = workerData as { path: string; days: number };
const send = (message: Message): void => parentPort?.postMessage(message);
const store = new Store(path);
const updater = new Updater(store, days, send);
const themes = process.env.GDELT_THEMES === "0" ? null : new KnowledgeFeed(store, (knowledge) => send({ knowledge }));

async function poll(): Promise<void> {
  try {
    const latest = process.env.GDELT_RSS === "0" ? null : await announcedFile();
    await updater.update(latest);
    void themes?.update(Date.now(), latest).catch(() => console.warn("GDELT topic data could not be refreshed."));
  } catch (error) {
    if (isDamaged(error)) {
      store.close();
      send("damaged");
      return;
    }
    // Such as a full disk. What is already held still answers searches.
    console.error("The news could not be updated.", error);
  }
  setTimeout(() => void poll(), POLL_MS);
}
void poll();
