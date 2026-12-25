import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { Engine } from "./engine.ts";
import type { LanguageCode } from "./languages.ts";

const { directory } = workerData as { directory: string };
const script = fileURLToPath(new URL("./bergamot/bergamot-translator-worker.js", import.meta.url));
const engine = Engine.start(script, directory);
// A failure to start is reported in reply to the first message.
engine.catch(() => undefined);

parentPort?.on("message", ({ code, texts }: { code: LanguageCode; texts: string[] }) => {
  engine
    .then((e) => e.translate(code, texts))
    .then(
      (translated) => parentPort?.postMessage({ texts: translated }),
      // WebAssembly exceptions arrive as bare numbers.
      (error: unknown) =>
        parentPort?.postMessage({ error: error instanceof Error ? error.message : "the engine failed" }),
    );
});
