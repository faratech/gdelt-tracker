import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { get } from "node:https";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import ipaddr from "ipaddr.js";
import { getDomain } from "tldts";
import robotsParser from "robots-parser";
import { HOUR, MINUTE } from "../../shared/time.ts";
import { Cache } from "../cache.ts";
import { extractReading, noText, type Reading } from "./extract.ts";

const BOT = "GDELTTracker";
const MAX_PAGE = 3_000_000;
const MAX_RULES = 524_288;
export interface PageResponse {
  status: number;
  body: string;
  location?: string;
  restricted?: boolean;
}
export type LoadPage = (url: URL, rules: boolean, signal: AbortSignal) => Promise<PageResponse>;

/** Always pin each socket to a checked DNS answer, redirects included. */
export function isPublicAddress(address: string): boolean {
  if (!isIP(address) || address.includes("%")) return false;
  const ip = ipaddr.parse(address);
  if (ip.range() !== "unicast") return false;
  if (ip.kind() === "ipv6") return ip.match(ipaddr.parse("2000::"), 3) && !ip.match(ipaddr.parse("2001::"), 23);
  return address !== "168.63.129.16";
}

export function publication(url: string): string | null {
  if (url.length > 3000 || !URL.canParse(url)) return null;
  const u = new URL(url);
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password || u.port || u.hostname.endsWith(".") ||
      !/^[a-z0-9.-]+\.[a-z]{2,63}$/u.test(u.hostname) || isIP(u.hostname) || /\.(?:localhost|local|internal|home|lan|invalid|onion|arpa)$/u.test(u.hostname)) return null;
  return getDomain(u.hostname, { allowPrivateDomains: true });
}

/** Publisher fetches are intentionally separate from API requests. No
 * ambient credentials, cookies, reader IP, or model token can be forwarded. */
export async function download(url: URL, rules: boolean, signal: AbortSignal): Promise<PageResponse> {
  if (url.protocol !== "https:" || !publication(url.href)) throw new Error("Invalid publication");
  const answers = await lookup(url.hostname, { all: true, order: "ipv4first" });
  const ip = answers[0];
  if (!ip || answers.some((a) => !isPublicAddress(a.address))) throw new Error("Unroutable publication");
  signal.throwIfAborted();
  const limit = rules ? MAX_RULES : MAX_PAGE;
  return new Promise((resolve, reject) => {
    const req = get(url, {
      agent: false, signal, family: ip.family,
      lookup: (_host, _options, done) => done(null, ip.address, ip.family),
      headers: {
        "User-Agent": `${BOT}/1.0 (+https://gdelt.faratech.dev/reports#method)`,
        Accept: rules ? "text/plain" : "text/html,application/xhtml+xml",
        "Accept-Encoding": "gzip, br, deflate",
      },
    }, (res) => {
      res.on("error", reject);
      const status = res.statusCode ?? 0;
      const mime = res.headers["content-type"] ?? "";
      const coding = (res.headers["content-encoding"] ?? "identity").toLowerCase();
      const restricted = noText(String(res.headers["x-robots-tag"] ?? "")) ||
        /\bai-input\s*=\s*no\b/iu.test(String(res.headers["content-signal"] ?? ""));
      if (status !== 200 || restricted || Number(res.headers["content-length"]) > limit ||
          (!rules && !/^(?:text\/html|application\/xhtml\+xml)\b/iu.test(mime)) ||
          !["gzip", "br", "deflate", "identity"].includes(coding)) {
        resolve({ status, body: "", location: res.headers.location, restricted: restricted || status === 200 });
        res.destroy();
        return;
      }
      const stream = coding === "br" ? res.pipe(createBrotliDecompress()) : coding === "gzip" ? res.pipe(createGunzip()) :
        coding === "deflate" ? res.pipe(createInflate()) : res;
      const parts: Buffer[] = [];
      let length = 0, received = 0;
      const stop = () => {
        reject(new Error("Publisher size limit"));
        res.destroy();
        stream.destroy();
      };
      res.on("data", (part: Buffer) => { if ((received += part.length) > limit) stop(); });
      stream.on("error", reject);
      stream.on("data", (part: Buffer) => {
        if ((length += part.length) > limit) stop();
        else parts.push(part);
      });
      stream.on("end", () => {
        const bytes = Buffer.concat(parts);
        const encoding = /charset\s*=\s*["']?([\w.-]+)/iu.exec(mime)?.[1];
        try {
          resolve({ status, body: new TextDecoder(encoding || "utf-8").decode(bytes) });
        } catch {
          resolve({ status, body: bytes.toString("utf8") });
        }
      });
    });
    req.on("error", reject);
  });
}

type Rules = ReturnType<typeof robotsParser>;
const redirects = [301, 302, 303, 307, 308];

/** Redirects cannot turn a news URL into an arbitrary external request. */
function destination(value: string, domain: string): URL | null {
  if (publication(value) !== domain) return null;
  const url = new URL(value);
  url.protocol = "https:";
  url.hash = "";
  return url;
}

export class Publishers {
  private readonly policies = new Cache<Rules | null>(300);
  private readonly pending = new Map<string, Promise<Rules | null>>();
  private readonly next = new Cache<number>(1000);
  private readonly load: LoadPage;

  constructor(load: LoadPage = download) {
    this.load = load;
  }

  private async policy(origin: string, domain: string): Promise<Rules | null> {
    const known = this.policies.get(origin, 6 * HOUR);
    if (known !== undefined) return known;
    const inFlight = this.pending.get(origin);
    if (inFlight) return inFlight;
    const promise = this.fetchRules(origin, domain).catch(() => null);
    this.pending.set(origin, promise);
    try {
      const rules = await promise;
      this.policies.set(origin, rules);
      return rules;
    } finally {
      this.pending.delete(origin);
    }
  }

  private async fetchRules(origin: string, domain: string): Promise<Rules | null> {
    const original = new URL("/robots.txt", origin);
    let url: URL | null = original;
    const signal = AbortSignal.timeout(3300);
    for (let i = 0; i <= 5 && url; i++) {
      const response = await this.load(url, true, signal);
      if (response.status === 404 || response.status === 410) return robotsParser(original.href, "");
      if (response.location && redirects.includes(response.status)) {
        url = destination(new URL(response.location, url).href, domain);
        continue;
      }
      if (response.status !== 200 || response.restricted || /^\s*</u.test(response.body) ||
          /content-signal\s*:[^\r\n]*\bai-input\s*=\s*no\b/iu.test(response.body)) return null;
      return robotsParser(original.href, response.body);
    }
    return null;
  }

  async read(link: string, headline: string): Promise<Reading | null> {
    const domain = publication(link);
    if (!domain) return null;
    const signal = AbortSignal.timeout(6500);
    let url = destination(link, domain);
    try {
      for (let i = 0; i <= 4 && url; i++) {
        if (url.pathname === "/" && !url.search) return null;
        const policy = await this.policy(url.origin, domain);
        if (!policy || !policy.isAllowed(url.href, BOT) || signal.aborted) return null;
        const later = this.next.get(url.origin, 24 * HOUR) ?? 0;
        if (later > Date.now()) {
          if (later - Date.now() > 1500) return null;
          await pause(later - Date.now() + 1, undefined, { signal });
          if ((this.next.get(url.origin, 24 * HOUR) ?? 0) > Date.now()) return null;
        }
        const gap = Math.max(1, policy.getCrawlDelay(BOT) ?? 0) * 1000;
        this.next.set(url.origin, Date.now() + gap);
        const response = await this.load(url, false, signal);
        if (response.status === 429) this.next.set(url.origin, Date.now() + Math.max(gap, 20 * MINUTE));
        if (response.restricted) return null;
        if (response.location && redirects.includes(response.status)) {
          url = destination(new URL(response.location, url).href, domain);
          continue;
        }
        return response.status === 200 ? extractReading(response.body, headline) : null;
      }
    } catch { /* A timeout, blocked page or parser error affects just this outlet. */ }
    return null;
  }
}
