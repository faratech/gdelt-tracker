import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { escaped, fillPage, type Site } from "./site.ts";
import { meta } from "./storyPage.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".json", ".svg", ".txt"]);

const policy = (photos: boolean): string => [
  "default-src 'self'",
  // Outlets' photos can come from anywhere.
  `img-src 'self' data:${photos ? " https: http:" : ""}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

/** A reverse proxy can attach this nonce to its verification script. Generate
 * it per response, even when the page body is built and compressed only once. */
export function setPagePolicy(res: ServerResponse, base: string): void {
  const nonce = randomBytes(18).toString("base64");
  res.setHeader("Content-Security-Policy", `${base}; script-src 'self' 'nonce-${nonce}'`);
}

interface Asset {
  /** The page as text, to be filled in for a story or a day. */
  html?: string;
  policy?: string;
  type: string;
  body: Buffer;
  gzip?: Buffer;
  brotli?: Buffer;
}

export type Assets = Map<string, Asset>;

/** The generic edition card contains no reader data. A direct story link
 * gets its own title, canonical URL and preview from the unmodified template. */
function editionPage(template: string, site: Site, desk: boolean): string {
  const tags = [
    meta("og:type", "website"),
    meta("og:site_name", escaped(site.name)),
    meta("og:title", escaped(site.name)),
    meta("og:description", desk ? "Read original AI reports on developing stories, check the sources and compare news coverage around the world." : "Compare how publishers around the world cover a story and explore the news on a live globe."),
  ];
  if (site.address) tags.push(
    meta("og:image", escaped(`${site.address}/cover.png`)), meta("og:image:width", "1200"), meta("og:image:height", "630"),
    meta("og:image:alt", `${escaped(site.name)} — How the world covers the news`), meta("twitter:card", "summary_large_image"),
  );
  return template.replace("<!-- head -->", () => tags.join("\n  "));
}

/** Read the built files once and compress them, so requests only copy memory. */
export function loadAssets(directory: URL, site: Site, feeds: boolean, desk = false): Assets {
  const root = fileURLToPath(directory);
  const assets: Assets = new Map();
  for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    const extension = extname(file.name);
    const page = extension === ".html";
    let html = page ? fillPage(readFileSync(path, "utf8"), site, feeds) : undefined;
    if (html && desk && file.name === "index.html") {
      html = html.replace('<!-- desk-feed -->', '<link rel="alternate" type="application/rss+xml" title="News desk" href="/reports.xml">')
        .replace('<!-- desk-link -->', '<a href="/reports">Read the news desk</a> for original articles with sources. ')
        .replace('<!-- desk-rss -->', '<a href="/reports.xml">News desk RSS</a>')
        .replace(/<meta name="description" content="[^"]*">/u, meta("description", "Read original AI reports on developing stories, check the sources and compare coverage from news outlets worldwide."))
        .replace('<html lang="en"', '<html lang="en" data-desk');
    }
    const body = html === undefined ? readFileSync(path) : Buffer.from(file.name === "index.html" ? editionPage(html, site, desk) : html);
    const asset: Asset = { type: TYPES[extension] ?? "application/octet-stream", body, ...(html !== undefined && { html, policy: policy(site.photos) }) };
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
  // Templates are not pages until they are filled in.
  if (!asset || path === "/day.html" || path === "/desk.html") return false;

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
  if (asset.policy) setPagePolicy(res, asset.policy);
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
