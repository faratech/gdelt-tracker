import { readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".json", ".svg"]);

const CSP = [
  "default-src 'self'",
  // Article images can come from any publisher.
  "img-src 'self' data: https: http:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

interface Asset {
  type: string;
  body: Buffer;
  gzip?: Buffer;
  brotli?: Buffer;
}

export type Assets = Map<string, Asset>;

/** Read the built files once and compress them, so requests only copy memory. */
export function loadAssets(directory: URL): Assets {
  const root = fileURLToPath(directory);
  const assets: Assets = new Map();
  for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    const extension = extname(file.name);
    const body = readFileSync(path);
    const asset: Asset = { type: TYPES[extension] ?? "application/octet-stream", body };
    if (COMPRESSIBLE.has(extension)) {
      asset.gzip = gzipSync(body);
      asset.brotli = brotliCompressSync(body, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 9 },
      });
    }
    assets.set(`/${relative(root, path).split(sep).join("/")}`, asset);
  }
  return assets;
}

export function serveAsset(
  assets: Assets,
  pathname: string,
  req: IncomingMessage,
  res: ServerResponse,
): boolean {
  const path = pathname === "/" ? "/index.html" : pathname;
  const asset = assets.get(path);
  if (!asset) return false;

  const accepts = String(req.headers["accept-encoding"] ?? "");
  let body = asset.body;
  if (asset.brotli && /\bbr\b/.test(accepts)) {
    body = asset.brotli;
    res.setHeader("Content-Encoding", "br");
  } else if (asset.gzip && /\bgzip\b/.test(accepts)) {
    body = asset.gzip;
    res.setHeader("Content-Encoding", "gzip");
  }
  if (asset.gzip) res.setHeader("Vary", "Accept-Encoding");
  if (path === "/index.html") res.setHeader("Content-Security-Policy", CSP);
  res.writeHead(200, {
    "Content-Type": asset.type,
    "Content-Length": body.length,
    // Built files carry a content hash in their name; the page itself does not.
    "Cache-Control": path.startsWith("/assets/")
      ? "public, max-age=31536000, immutable"
      : "no-cache",
  });
  res.end(req.method === "HEAD" ? undefined : body);
  return true;
}
