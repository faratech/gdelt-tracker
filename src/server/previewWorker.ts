import { readFileSync } from "node:fs";
import { parentPort } from "node:worker_threads";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import shapes from "globe-shapes";
import { middles } from "../shared/places.ts";
import type { Article } from "../shared/types.ts";
import { previewOf, type ReportCover } from "./preview.ts";

for (const [name, [lng, lat]] of shapes.countries) middles.set(name, [lng / 10, lat / 10]);
const file = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./preview/${name}`, import.meta.url)));
const ready = initWasm(file("resvg.wasm"));
const fontBuffers = ["title.woff2", "text.woff2", "editorial.woff2"].map(file);

parentPort?.on("message", async ({ number, articles, name, report }: { number: number; articles: Article[]; name: string; report?: ReportCover }) => {
  let png: Uint8Array | null = null;
  try {
    await ready;
    const drawing = new Resvg(previewOf(articles, shapes, name, report), { font: { fontBuffers, defaultFontFamily: "Geist" } });
    const image = drawing.render();
    png = image.asPng();
    image.free();
    drawing.free();
  } catch (error) {
    console.error("A preview could not be drawn.", error);
  }
  parentPort?.postMessage({ number, png });
});
