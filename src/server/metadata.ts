/** The Article List is derived from this larger GDELT source. Keep only
 * the fields needed for a news card and discard the markup and JSON-LD. */
const wanted = new Set(["og:title", "twitter:title", "description", "og:description", "twitter:description",
  "og:image", "twitter:image", "article:published_time", "datepublished", "dc.date.issued", "pubdate", "date"]);

export function embeddedMetadata(raw: Record<string, unknown>): Record<string, unknown> {
  const tags = new Map<string, string>();
  if (Array.isArray(raw.metatags)) for (const item of raw.metatags.slice(0, 300)) {
    if (typeof item?.key !== "string" || typeof item.value !== "string") continue;
    const key = item.key.toLowerCase();
    if (!wanted.has(key) || tags.has(key) || item.value.length > 8192) continue;
    const value = item.value.trim();
    if (value) tags.set(key, value);
  }
  const from = (...keys: string[]) => keys.map((key) => tags.get(key)).find(Boolean);
  // GEMG uses language names, while GAL uses codes. The GEMG date
  // denotes the observation time. Only trust explicit publication tags.
  const name = typeof raw.lang === "string" ? raw.lang.trim().toLowerCase() : "";
  const lang = /^(?:chinese|chineset)$/u.test(name) ? "Chinese" :
    /^[a-z][a-z -]{2,40}$/u.test(name) && name !== "unknown" ? name.replace(/\b[a-z]/gu, (c) => c.toUpperCase()) : "";
  return {
    url: raw.url, lang,
    title: from("og:title", "twitter:title") ?? raw.title,
    desc: from("description", "og:description", "twitter:description"),
    image: from("og:image", "twitter:image"),
    date: from("article:published_time", "datepublished", "dc.date.issued", "pubdate", "date"),
  };
}
