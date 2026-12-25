// Loads GDELT's article files on a thread of its own, as reading a week of them
// takes minutes and would hold up searches.
import { parentPort, workerData } from "node:worker_threads";
import type { Message } from "./archive.ts";
import { isDamaged, Store } from "./store.ts";
import { POLL_MS, Updater } from "./updater.ts";

const { path, days } = workerData as { path: string; days: number };
const send = (message: Message): void => parentPort?.postMessage(message);
const store = new Store(path);
const updater = new Updater(store, days, send);

async function poll(): Promise<void> {
  try {
    await updater.update();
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
