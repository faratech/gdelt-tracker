// The addresses of stories, which the page and the server both make.

const ids = new Map<string, string>();
// A long-lived server and a tab that stays open for days both see new URLs
// forever. Memoization only needs to cover a few recent result pages.
const MAX_IDS = 8192;

/** A short name for an address, for links to a story and for remembering what was read. */
export function idOf(url: string): string {
  let id = ids.get(url);
  if (id === undefined) {
    let [a, b] = [0x811c9dc5, 0x1b873593];
    for (let i = 0; i < url.length; i++) {
      const code = url.charCodeAt(i);
      a = Math.imul(a ^ code, 0x01000193);
      b = Math.imul(b ^ code, 0x5bd1e995);
    }
    id = ((a >>> 0) * 2 ** 20 + ((b >>> 0) % 2 ** 20)).toString(36);
    if (ids.size >= MAX_IDS) ids.clear();
    ids.set(url, id);
  }
  return id;
}

const LONGEST = 70;

/** A headline as part of an address: "Dam bursts in Peru" becomes "dam-bursts-in-peru". */
export function slugOf(title: string): string {
  const plain = title.normalize("NFKD").replace(/\p{M}|['’‘]/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  // Cut between words.
  return plain.length <= LONGEST ? plain : plain.slice(0, LONGEST + 1).replace(/-[^-]*$/, "");
}

/** The address of a story's page. The name of any of its reports leads there, and the headline is only to be read. */
export function storyPath(id: string, title: string): string {
  const slug = slugOf(title);
  return `/story/${id}${slug && `/${slug}`}`;
}

/** The name in the address of a story's page, or null if it is of something else. */
export const storyIn = (pathname: string): string | null => /^\/story\/([0-9a-z]{1,12})(?:\/[^/]*)?\/?$/.exec(pathname)?.[1] ?? null;
