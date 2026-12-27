// Some distribution builds of Node omit native TypeScript support. Use the
// project's pinned compiler in that case without changing the user's Node.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 21)) throw new Error("Use Node 22.21 or newer. See .nvmrc for the tested version.");

const { DatabaseSync } = await import("node:sqlite");
const db = new DatabaseSync(":memory:");
try {
  db.exec("CREATE VIRTUAL TABLE probe USING fts5(title, content='', contentless_delete=1)");
} catch (cause) {
  throw new Error("This build of Node needs SQLite with FTS5 and contentless delete support. Use the version in .nvmrc.", { cause });
} finally {
  db.close();
}

if (!process.features.typescript) {
  const { transformSync } = await import("esbuild");
  registerHooks({
    load(url, context, next) {
      if (!url.startsWith("file:") || !url.endsWith(".ts")) return next(url, context);
      const { code } = transformSync(readFileSync(new URL(url), "utf8"), {
        loader: "ts", format: "esm", target: "node22", sourcefile: url, sourcemap: "inline",
      });
      return { format: "module", shortCircuit: true, source: code };
    },
  });
}
