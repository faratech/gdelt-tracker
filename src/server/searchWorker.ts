import { parentPort, workerData } from "node:worker_threads";
import { Archive } from "./archive.ts";
import type { Request, Reply } from "./reader.ts";
import { isDamaged, Store } from "./store.ts";

let archive: Archive | undefined;
let requestedAt = 0;
let damaged = false;
parentPort?.on("message", ({ key, query, progress, now }: Request) => {
  const reply: Reply = { key };
  try {
    requestedAt = now;
    archive ??= new Archive(new Store(workerData as string, false, true), () => requestedAt);
    archive.onDamage = () => { damaged = true; };
    archive.update(progress);
    reply.found = archive.search(query);
    reply.damaged = damaged;
  } catch (error) {
    reply.damaged = isDamaged(error);
    reply.error = String(error);
  }
  parentPort?.postMessage(reply);
});
