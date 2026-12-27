import { createHash } from "node:crypto";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { spawn } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import * as esbuild from "esbuild";
import { globeShapes } from "./scripts/land.ts";

const watch = process.argv.includes("--watch");
const out = "dist/public";

await rm("dist", { recursive: true, force: true });
await mkdir(out, { recursive: true });

/** Write the pages with the hashed names of the files they need. */
const page = {
  name: "page",
  setup(build) {
    build.onEnd(async ({ metafile, errors }) => {
      if (errors.length > 0) return;
      const built = Object.entries(metafile.outputs);
      const entry = (source) => {
        const found = built.find(([, output]) => output.entryPoint === source);
        return found[0].slice(out.length);
      };
      const font = (name) => built.find(([path]) => path.includes(`${name}-normal`) && path.endsWith(".woff2"))[0].slice(out.length);
      for (const file of ["index.html", "day.html", "desk.html", "offline.html"]) {
        const html = (await readFile(`src/client/${file}`, "utf8"))
          .replace("{{styles}}", entry("src/client/styles.css"))
          .replace("{{theme}}", entry("src/client/theme.ts"))
          .replace("{{desk}}", entry("src/client/desk.ts"))
          .replace("{{offline}}", entry("src/client/offline.ts"))
          .replace("{{title-font}}", font("newsreader-latin-standard"))
          .replace("{{text-font}}", font("geist-latin-wght"))
          .replace("{{main}}", entry("src/client/main.ts"));
        await writeFile(`${out}/${file}`, html);
      }
      await cp("src/client/favicon.svg", `${out}/favicon.svg`);
      const shell = ["/offline.html", "/favicon.svg", entry("src/client/styles.css"), entry("src/client/theme.ts"),
        entry("src/client/offline.ts"), font("bricolage-grotesque-latin-opsz"), font("newsreader-latin-standard"), font("geist-latin-wght")];
      const worker = (await readFile("src/client/service-worker.js", "utf8")).replace("/* assets */ []", JSON.stringify(shell));
      const version = createHash("sha256").update(worker).update(await readFile(`${out}/offline.html`)).update(await readFile("src/client/favicon.svg")).digest("hex").slice(0, 16);
      await writeFile(`${out}/sw.js`, worker.replace("{{version}}", version));
    });
  },
};

let shapes;
/** Supply the dots and lines that draw the land. */
const land = {
  name: "land",
  setup(build) {
    build.onResolve({ filter: /^globe-shapes$/ }, ({ path }) => ({ path, namespace: "land" }));
    build.onLoad({ filter: /.*/, namespace: "land" }, async () => ({ contents: JSON.stringify(await (shapes ??= globeShapes())), loader: "json" }));
  },
};

const client = {
  entryPoints: ["src/client/main.ts", "src/client/theme.ts", "src/client/styles.css", "src/client/offline.ts", "src/client/desk.ts"],
  bundle: true,
  minify: !watch,
  sourcemap: watch,
  format: "iife",
  target: ["es2022", "safari16"],
  outdir: `${out}/assets`,
  entryNames: "[name]-[hash]",
  assetNames: "[name]-[hash]",
  loader: { ".woff2": "file", ".webp": "file" },
  publicPath: "/assets",
  metafile: true,
  logLevel: "warning",
  plugins: [land, page],
};

const server = {
  entryPoints: {
    server: "src/server/index.ts",
    "search-worker": "src/server/searchWorker.ts",
    "archive-worker": "src/server/archiveWorker.ts",
    "ngram-worker": "src/server/ngramWorker.ts",
    "publisher-worker": "src/server/desk/sourceWorker.ts",
    "preview-worker": "src/server/previewWorker.ts",
    "translate-worker": "src/server/translate/worker.ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outdir: "dist",
  sourcemap: true,
  logLevel: "warning",
  plugins: [land],
};

// The licences of what the page and the server are made with ask for their text to go along.
const notices = await Promise.all(
  [
    ["GDELT tracker", "LICENSE"],
    ["Bricolage Grotesque", "node_modules/@fontsource-variable/bricolage-grotesque/LICENSE"],
    ["Newsreader", "node_modules/@fontsource-variable/newsreader/LICENSE"],
    ["Geist", "node_modules/@fontsource-variable/geist/LICENSE"],
    ["world-atlas", "node_modules/world-atlas/LICENSE"],
    ...["ipaddr.js", "tldts", "tldts-core", "parse5", "entities"].map((name) => [name, `node_modules/${name}/LICENSE`]),
    ["robots-parser", "node_modules/robots-parser/LICENSE.md"],
  ].map(async ([name, file]) => `${name}\n${"=".repeat(name.length)}\n\n${(await readFile(file, "utf8")).trim()}\n`),
);
notices.push("Translation\n===========\n\nBergamot Translator, unchanged, under the Mozilla Public License 2.0: https://mozilla.org/MPL/2.0/\nIts source is at https://github.com/browsermt/bergamot-translator\nThe language models are Mozilla's: https://github.com/mozilla/translations\n");
notices.push("Pictures for shared links\n=========================\n\nresvg-js, unchanged, under the Mozilla Public License 2.0: https://mozilla.org/MPL/2.0/\nIts source is at https://github.com/thx/resvg-js\n");
await writeFile(`${out}/licenses.txt`, notices.join("\n\n"));

await cp("test/fixture.json", "dist/fixture.json");
// The same vector mark supplies home-screen icons at each device size.
await initWasm(await readFile("node_modules/@resvg/resvg-wasm/index_bg.wasm"));
const appIcon = await readFile("src/client/app-icon.svg", "utf8");
for (const width of [180, 192, 512]) {
  const icon = new Resvg(appIcon, { fitTo: { mode: "width", value: width } });
  const image = icon.render();
  await writeFile(`${out}/icon-${width}.png`, image.asPng());
  image.free();
  icon.free();
}
// What draws the pictures for shared links.
for (const [from, to] of [
  ["@resvg/resvg-wasm/index_bg.wasm", "resvg.wasm"],
  ["@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-800-normal.woff2", "title.woff2"],
  ["@fontsource/geist/files/geist-latin-600-normal.woff2", "text.woff2"],
  ["@fontsource-variable/newsreader/files/newsreader-latin-standard-normal.woff2", "editorial.woff2"],
]) {
  await cp(`node_modules/${from}`, `dist/preview/${to}`);
}
for (const file of ["bergamot-translator-worker.js", "bergamot-translator-worker.wasm"]) {
  await cp(`node_modules/@browsermt/bergamot-translator/worker/${file}`, `dist/bergamot/${file}`);
}

if (watch) {
  // The server reads the built files when it starts, so restart it after either
  // build changes, once both have finished at least once.
  let child;
  let timer;
  const done = new Set();
  const restart = (name) => ({
    name: "restart",
    setup(build) {
      build.onEnd(({ errors }) => {
        if (errors.length > 0) return;
        done.add(name);
        if (done.size < 2) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          child?.kill();
          child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "dist/server.js"], { stdio: "inherit" });
        }, 150);
      });
    },
  });
  const contexts = await Promise.all([
    esbuild.context({ ...client, plugins: [page, restart("client")] }),
    esbuild.context({ ...server, plugins: [land, restart("server")] }),
  ]);
  await Promise.all(contexts.map((context) => context.watch()));
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      child?.kill();
      process.exit(0);
    });
  }
} else {
  await Promise.all([esbuild.build(client), esbuild.build(server)]);
}
