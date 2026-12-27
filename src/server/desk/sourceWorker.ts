import { parentPort } from "node:worker_threads";
import { Publishers } from "./publisher.ts";

const publishers = new Publishers();
parentPort!.on("message", async ({ id, url, title }: { id: number; url: string; title: string }) => {
  const reading = await publishers.read(url, title).catch(() => null);
  parentPort!.postMessage({ id, reading });
});
