import { hash } from "node:crypto";
import { createGunzip, gunzipSync } from "node:zlib";
import { idOf } from "../shared/links.ts";
import { sectionBit, type Section } from "../shared/sections.ts";
import { httpUrl, isPlaceless, tidyTitle, withoutOutlet } from "./gdelt.ts";
import { countryOf, languageName } from "./updater.ts";
import type { Entry } from "./store.ts";

// https://blog.gdeltproject.org/using-the-new-web-ngrams-dataset-to-find-relevant-coverage/
// Each minute gives a new ID namespace. Never join a DOCID to another minute.
const MAX_DOCUMENTS = 65_535;
const MAX_TEXT = 192 * 1024 ** 2;
const MAX_HITS = 12_000_000;
const MAX_PER_DOCUMENT = 90_000;
const MAX_WORDS = 4;
const MAX_LINE = 1024;
const BUCKETS = 2048;
const hitBytes = 8;

export interface PhraseKey { bucket: number; lo: number; hi: number }
export interface Signals { sections: number; phrases: number[] }
export interface GramBatch {
  at: number;
  catalog: Entry[];
  signals: [string, Signals][];
  postings: Map<number, Buffer>;
  entries: number;
  documents: number;
}

export function tokens(text: string): string[] {
  return text.normalize("NFKC").toLowerCase().replaceAll("’", "'").split(/\s+/u)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ""));
}

/** Only unordered membership is stored. A key consists of an 11-bit
 * bucket and a 48-bit fingerprint. There are no positions or snippets. */
export function phraseKey(text: string): PhraseKey {
  const bytes = hash("sha256", text, "buffer");
  return { bucket: bytes.readUInt16LE(6) % BUCKETS, lo: bytes.readUInt32LE(), hi: bytes.readUInt16LE(4) };
}

export const phraseId = ({ hi, lo }: PhraseKey): number => hi * 2 ** 32 + lo;

/** Bucket records consist of six fingerprint bytes and a two-byte slot.
 * Read only the buckets for this query and intersect within each minute. */
export function matches(buffer: Uint8Array, key: PhraseKey): Set<number> {
  const result = new Set<number>();
  const data = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  for (let i = 0; i + hitBytes <= buffer.length; i += hitBytes) {
    if (data.getUint32(i, true) === key.lo && data.getUint16(i + 4, true) === key.hi) result.add(data.getUint16(i + 6, true));
  }
  return result;
}

class Bucket {
  private bytes = Buffer.allocUnsafe(4096);
  private end = 0;
  push({ hi, lo }: PhraseKey, slot: number): void {
    if (this.end >= this.bytes.length) {
      const larger = Buffer.allocUnsafe(this.bytes.length * 2);
      this.bytes.copy(larger);
      this.bytes = larger;
    }
    this.bytes.writeUInt32LE(lo, this.end);
    this.bytes.writeUInt16LE(hi, this.end + 4);
    this.bytes.writeUInt16LE(slot, this.end + 6);
    this.end += hitBytes;
  }
  finish(): Buffer { return this.bytes.subarray(0, this.end); }
}

// Repeated or complementary phrases count as topic evidence. The normal
// desk still requires support from other sites and headline or lead text.
const sectionPhrases: Record<Section, string[]> = {
  world: ["peace talks", "ceasefire agreement", "security council", "foreign ministry", "air strikes", "humanitarian aid", "armed forces", "war crimes", "international border"],
  politics: ["election commission", "general election", "election campaign", "political party", "opposition leader", "parliamentary elections", "voting rights", "house of representatives", "supreme court"],
  business: ["interest rates", "stock market", "stock exchange", "share price", "central bank", "quarterly earnings", "trade deficit", "financial markets", "monetary policy", "fiscal year"],
  technology: ["artificial intelligence", "machine learning", "data centers", "data centres", "cloud computing", "cyber attack", "data breach", "open source", "language models", "memory chips"],
  science: ["space station", "space telescope", "solar system", "research team", "peer reviewed", "climate change", "global warming", "fossil record", "quantum physics"],
  health: ["clinical trial", "clinical trials", "public health", "health ministry", "health care", "medical treatment", "cancer patients", "disease control", "world health organization", "drug administration"],
  sport: ["premier league", "champions league", "head coach", "regular season", "second half", "playoff spot", "free throws", "penalty kick", "test match", "world cup", "grand slam"],
  culture: ["box office", "film festival", "award ceremony", "academy awards", "studio album", "television series", "film industry", "music video", "record label", "streaming service"],
};
const categories = new Map<string, number>();
for (const [name, phrases] of Object.entries(sectionPhrases)) {
  for (const term of phrases) categories.set(term, sectionBit(name as Section));
}

interface Document { slot: number; english: boolean }

export function contents(gzip: Buffer, at: number, outlets: ReadonlyMap<string, string>) {
  const catalog: Entry[] = [];
  const docs = new Map<number, Document>();
  const seen = new Set<string>();
  const text = gunzipSync(gzip, { maxOutputLength: 16 * 1024 ** 2 }).toString("utf8");
  for (const line of text.split("\n")) {
    if (!line || line.length > 32_768) continue;
    const row = JSON.parse(line) as { ID: number; url: string; date: string; lang: string; title?: string; img?: string };
    if (typeof row.date !== "string" || Date.parse(row.date) !== at || !Number.isSafeInteger(row.ID) || row.ID < 0 ||
        docs.has(row.ID) || docs.size >= MAX_DOCUMENTS) throw new Error("Unexpected GDELT Web NGrams table of contents.");
    const url = httpUrl(row.url);
    if (!url || url.length > 8192 || seen.has(url)) continue;
    seen.add(url);
    const domain = new URL(url).hostname;
    const title = typeof row.title === "string" && row.title.length <= 2048 ? withoutOutlet(tidyTitle(row.title), domain) : "";
    docs.set(row.ID, { slot: catalog.length, english: row.lang === "en" });
    catalog.push({ title, url, domain, image: httpUrl(row.img), summary: "",
      country: isPlaceless(url) ? "" : countryOf(domain, outlets), language: languageName(typeof row.lang === "string" ? row.lang : "") });
  }
  if (!docs.size) throw new Error("No GDELT Web NGrams documents.");
  return { docs, catalog };
}

/** Process one document at a time. GDELT supplies sliding quadgrams and
 * the shorter tail rows. Their prefixes cover one through four words.
 * A phrase's count is the sum of counts for rows beginning with it. */
export async function buildGrams(at: number, toc: Buffer, gzip: Buffer, outlets: ReadonlyMap<string, string> = new Map()): Promise<GramBatch> {
  const { docs, catalog } = contents(toc, at, outlets);
  const signals: GramBatch["signals"] = [];
  const bins = new Map<number, Bucket>();
  const frequencies = new Map<string, number>();
  let document: Document | undefined;
  let last = -1, entries = 0, documents = 0;
  function finish() {
    if (!document || !frequencies.size) return;
    documents++;
    const votes = new Map<number, number>();
    const repeated: { id: number; n: number }[] = [];
    for (const [term, count] of frequencies) {
      const n = Math.abs(count);
      if (++entries > MAX_HITS) throw new Error("GDELT Web NGrams batch exceeds the index limit.");
      const key = phraseKey(term);
      let bin = bins.get(key.bucket);
      if (!bin) bins.set(key.bucket, bin = new Bucket());
      bin.push(key, document.slot);
      if (!document.english) continue;
      const bit = categories.get(term);
      if (bit) votes.set(bit, (votes.get(bit) ?? 0) + n);
      if (n >= 2 && /^[\p{L}\p{N}]{3,} [\p{L}\p{N}]{3,}$/u.test(term)) repeated.push({ id: phraseId(key), n });
    }
    let sections = 0;
    for (const [bit, n] of votes) if (n >= 2) sections |= bit;
    const phrases = repeated.sort((a, b) => b.n - a.n).slice(0, 40).map((r) => r.id);
    if (sections || phrases.length) signals.push([idOf(catalog[document.slot]!.url), { sections, phrases }]);
    frequencies.clear();
  }
  function consume(line: string) {
    if (line.length > MAX_LINE) return;
    const first = line.indexOf("\t"), end = line.lastIndexOf("\t");
    if (first < 1 || first === end) return;
    const id = Number(line.slice(0, first)), count = Number(line.slice(end + 1));
    if (!Number.isSafeInteger(id) || id < 0 || !Number.isSafeInteger(count) || count < 1) return;
    if (id !== last) {
      if (id < last) throw new Error("Unordered GDELT Web NGrams.");
      finish();
      last = id;
      document = docs.get(id);
    }
    if (!document || frequencies.size >= MAX_PER_DOCUMENT) return;
    const words = tokens(line.slice(first + 1, end));
    if (words.length > MAX_WORDS) return;
    // Recover interior phrases even when the final shorter rows are
    // missing. Negative values are lower bounds only. A direct prefix
    // replaces them, so overlapping windows never inflate counts.
    for (let i = 0; i < words.length; i++) {
      let term = "";
      for (let j = i; j < words.length; j++) {
        const word = words[j]!;
        if (!word || word.length > 128) break;
        term = term ? term + " " + word : word;
        const known = frequencies.get(term) ?? 0;
        if (!i) frequencies.set(term, Math.max(0, known) + count);
        else if (known <= 0 && -known < count) frequencies.set(term, -count);
      }
    }
  }
  const unzip = createGunzip({ chunkSize: 128 * 1024 });
  unzip.setEncoding("utf8");
  unzip.end(gzip);
  let prefix = "", size = 0;
  for await (const chunk of unzip) {
    const text = String(chunk);
    if ((size += Buffer.byteLength(text)) > MAX_TEXT) throw new Error("GDELT Web NGrams file exceeds the text limit.");
    const lines = (prefix + text).split("\n");
    prefix = lines.pop()!;
    if (prefix.length > 64 * 1024) throw new Error("Malformed GDELT Web NGrams line.");
    for (const line of lines) consume(line);
  }
  if (prefix) consume(prefix);
  finish();
  if (!documents) throw new Error("No matching GDELT Web NGrams rows.");
  const postings = new Map([...bins].map(([key, bin]) => [key, bin.finish()]));
  return { at, catalog, signals, postings, entries, documents };
}
