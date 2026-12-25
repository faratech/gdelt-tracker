// What a copy open to the public does differently from one's own.
import { readFileSync, watchFile } from "node:fs";
import type { Article } from "../shared/types.ts";
import { shorten } from "./summary.ts";

export interface Site {
  /** What it calls itself. */
  name: string;
  /** Show outlets' photos. They often belong to agencies that charge for their use. */
  photos: boolean;
  /** The most of a summary to pass on, in characters. Null for all of it. */
  excerpt: number | null;
  /** Where to ask for a removal: an email or web address. */
  contact: string | null;
  /** Search engines may list its stories. */
  open: boolean;
  /** Where it is on the web, such as https://example.com. Null to go by what each visitor asked for. */
  address: string | null;
}

const EXCERPT = 150;
const NAME = "GDELT tracker";
const LONGEST_NAME = 40;

/** Tells browsers and news readers where the feeds are. */
export const FEEDS = [["Big stories", "/feed.xml"], ["Each day", "/daily.xml"]].map(([title, path]) => `<link rel="alternate" type="application/rss+xml" title="${title}" href="${path}">`).join("\n  ");

export function siteFrom(env: Record<string, string | undefined>): Site {
  const open = env.PUBLIC_SITE === "1";
  const contact = env.CONTACT?.trim() || null;
  if (contact && !contactLink(contact)) throw new Error("CONTACT must be an email address or a web address");
  const name = env.SITE_NAME?.trim() || NAME;
  if (name.length > LONGEST_NAME || /\p{Cc}/u.test(name)) throw new Error(`SITE_NAME must be one line of at most ${LONGEST_NAME} characters`);
  const address = env.SITE_URL?.trim().replace(/\/+$/, "") || null;
  if (address && !(/^https?:\/\/[^/]+$/.test(address) && URL.canParse(address))) throw new Error("SITE_URL must be a web address without a path, such as https://example.com");
  return { name, open, address, photos: env.PHOTOS ? env.PHOTOS !== "0" : !open, excerpt: open ? EXCERPT : null, contact };
}

function contactLink(contact: string): string | null {
  if (/^https?:\/\//.test(contact) && URL.canParse(contact)) return contact;
  return /^[^\s@<>"]+@[^\s@<>"]+$/.test(contact) ? `mailto:${contact}` : null;
}

export const escaped = (text: string): string => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The page as built, with this site's settings filled in.
 * @param feeds Whether there are stories to make feeds of.
 */
export function fillPage(html: string, { name, photos, contact }: Pick<Site, "name" | "photos" | "contact">, feeds: boolean): string {
  const link = contact && contactLink(contact);
  const removal = link ? `To have something removed, use <a href="${escaped(link)}">${escaped(contact ?? "")}</a>.` : "";
  const page = feeds ? html : html.replaceAll(/<!-- feeds -->.*?<!-- \/feeds -->/gs, "");
  return page.replaceAll("{{name}}", () => escaped(name)).replace('<html lang="en">', `<html lang="en"${photos ? "" : ' data-photos="off"'}>`).replace("<!-- removal -->", () => removal);
}

/** An address without what differs between links to one page. */
function plainAddress(url: string): string {
  const { hostname, pathname, search } = new URL(url);
  return hostname.replace(/^www\d?\./, "") + pathname.replace(/\/+$/, "") + search;
}

/** Outlets and articles that are not to be shown, from a file with one on each line. */
export class Removals {
  /** Goes up with each change. */
  version = 0;
  private outlets = new Set<string>();
  private addresses = new Set<string>();

  constructor(text = "") {
    this.read(text);
  }

  read(text: string): void {
    this.version++;
    this.outlets = new Set();
    this.addresses = new Set();
    for (const line of text.split("\n")) {
      const entry = line.replace(/(^|\s)#.*/, "").trim();
      if (!entry) continue;
      const url = /^https?:\/\//i.test(entry) ? entry : `https://${entry}`;
      if (!URL.canParse(url)) {
        console.error(`The list of removals has a line that is not an address: ${entry}`);
        continue;
      }
      const address = plainAddress(url);
      (address.includes("/") || address.includes("?") ? this.addresses : this.outlets).add(address);
    }
  }

  has({ url, domain }: Pick<Article, "url" | "domain">): boolean {
    if (this.addresses.size > 0 && this.addresses.has(plainAddress(url))) return true;
    if (this.outlets.size === 0) return false;
    // An outlet's other sites, such as sport.example.com, go with it.
    const parts = domain.toLowerCase().replace(/^www\d?\./, "").split(".");
    return parts.some((_, i) => this.outlets.has(parts.slice(i).join(".")));
  }
}

/** Follow a list on disk, so that a removal takes effect without a restart. */
export function watchRemovals(path: string, onChange: () => void): Removals {
  const read = (): string => {
    try {
      return readFileSync(path, "utf8");
    } catch (error) {
      // There need not be one.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return "";
    }
  };
  // A list that cannot be read at the start stops the server, rather than show what should be gone.
  const removals = new Removals(read());
  watchFile(path, { interval: 5000, persistent: false }, () => {
    try {
      removals.read(read());
      onChange();
    } catch (error) {
      console.error("The list of removals could not be read, so the last one still holds.", error);
    }
  });
  return removals;
}

/** What may be passed on of some articles. */
export function shown(articles: Article[], { photos, excerpt }: Site, removals: Removals): Article[] {
  return articles
    .filter((a) => !removals.has(a))
    .map((a) => ({ ...a, image: photos ? a.image : null, summary: excerpt === null ? a.summary : shorten(a.summary, excerpt) }));
}
