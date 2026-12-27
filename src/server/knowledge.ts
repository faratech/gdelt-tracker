import { crc32, gzipSync, gunzipSync, inflateRawSync } from "node:zlib";
import { COUNTRIES } from "../shared/countries.ts";
import { idOf } from "../shared/links.ts";
import { sectionBit, SECTIONS, type Section } from "../shared/sections.ts";
import { HOUR } from "../shared/time.ts";
import { QUARTER, type Store } from "./store.ts";
import { announcement, download, MAX_FILE, type GetFile } from "./gdeltFiles.ts";

// https://data.gdeltproject.org/documentation/GDELT-Global_Knowledge_Graph_Codebook-V2.1.pdf
// Select specific topics. The presence of a common tag such as LEADER,
// MEDIA_SOCIAL or GENERAL_HEALTH alone is weak evidence for a section.
const rules: Record<Section, RegExp> = {
  world: /^(?:ARMEDCONFLICT|CEASEFIRE|TERROR|WB_(?:2462|2471|2473)_.*|REFUGEES|UNREST_BELLIGERENT)$/u,
  politics: /^(?:ELECTION|LEGISLATION|EPU_POLICY_(?:POLITICAL|CONGRESS|CONGRESSIONAL|LEGISLATION)|POLITICAL_TURMOIL|DEMOCRACY)$/u,
  business: /^(?:ECON_(?:STOCKMARKET|TAXATION|ENTREPRENEURSHIP|CURRENCY_EXCHANGE_RATE|COST_OF_LIVING|CENTRALBANK|INFLATION|UNEMPLOYMENT|TRADE|BANKRUPTCY)|EPU_CATS_(?:MONETARY_POLICY|TRADE_POLICY)|WB_(?:1920|318|1234|855|471)_.*)$/u,
  technology: /^(?:CYBER_ATTACK|WB_(?:286|669|2369|1084)_.*|SOC_INNOVATION|TAX_FNCACT_PROGRAMMER)$/u,
  science: /^(?:SCIENCE|ENV_CLIMATECHANGE|ENV_BIODIVERSITY|NATURAL_DISASTER_(?:HURRICANE|TYPHOON|TORNADO|EARTHQUAKE|FLOODING|SEVERE_WEATHER|WILDFIRE|CYCLONE)|TAX_FNCACT_(?:SCIENTIST|ASTRONAUT|ASTRONOMER))$/u,
  health: /^(?:WB_(?:635|1406|1350|2165|1430|1458)_.*|UNGP_HEALTHCARE|TAX_DISEASE_.+|TAX_AIDGROUPS_WORLD_HEALTH_ORGANIZATION)$/u,
  sport: /^TAX_FNCACT_(?:ATHLETE|FOOTBALLER|QUARTERBACK|CRICKETER|MIDFIELDER|GOALKEEPER|OLYMPIAN|STRIKER|TENNIS_PLAYER)S?$/u,
  culture: /^TAX_FNCACT_(?:MUSICIAN|SINGER|ACTRESS|FILMMAKER|COMPOSER|NOVELIST|RAPPER|CELEBRITY|DANCER)S?$/u,
};
const names = Object.keys(SECTIONS) as Section[];
const MAX_TEXT = 112 * 1024 ** 2;
const WINDOW = 13 * HOUR;
const stamp = (time: number) => new Date(time).toISOString().replace(/\D/gu, "").slice(0, 14);
const endpoint = "https://data.gdeltproject.org/gdeltv2/";

export interface Knowledge {
  latest: number;
  batches: number;
  topics: Map<string, number>;
  /** Geographic mentions per document. They are never an event location by themselves. */
  places?: Map<string, PlaceHint[]>;
}

export type PlaceHint = [name: string, countryCode: string, state?: string];
type Batch = { at: number; entries: [string, number][]; places: [string, PlaceHint[]][] };

const countryCodes = new Set(COUNTRIES.map((c) => c.code));
const validPlace = (s: string) => s.length >= 3 && s.length <= 64 && /^\p{Lu}[\p{L}\p{M} ’'.-]+$/u.test(s);

/** GKG column 10 lists unique locations mentioned in a document.
 * Keep only geographic names, FIPS codes and (for US cities) the state.
 * Exclude coordinates, offsets, people, organisations and document text. */
function placeHints(field: string): PlaceHint[] {
  const places: PlaceHint[] = [];
  for (const item of field.slice(0, 8192).split(";", 72)) {
    const [kind, label, code] = item.split("#", 3);
    if (!code || !countryCodes.has(code) || !label || !/^[2345]$/u.test(kind ?? "")) continue;
    const [key, state] = label.split(", ", 3);
    if (!key || !validPlace(key)) continue;
    // Detach strings from the large GKG row before retaining a label.
    const name = Buffer.from(key).toString();
    if (kind === "3" && code === "US" && state && validPlace(state) && state !== name && state !== "United States") {
      places.push([name, code, Buffer.from(state).toString()]);
    } else places.push([name, code]);
    if (places.length >= 16) break;
  }
  return places;
}

/** Read just the documented GDELT single deflated CSV member in memory.
 * No paths are extracted. Reject any other format and bound both sizes. */
function csv(file: Buffer, at: number): Buffer {
  const bad = () => new Error("Invalid GDELT knowledge graph file.");
  if (file.length < 32 || file.length > MAX_FILE || file.readUInt32LE() !== 0x04034b50 ||
    file.readUInt16LE(6) !== 0 || file.readUInt16LE(8) !== 8) throw bad();
  const size = file.readUInt32LE(18), inflated = file.readUInt32LE(22);
  const end = 30 + file.readUInt16LE(26);
  const start = end + file.readUInt16LE(28);
  if (file.toString("utf8", 30, end).toLowerCase() !== stamp(at) + ".gkg.csv" ||
      !size || !inflated || inflated > MAX_TEXT || start + size > file.length) throw bad();
  const text = inflateRawSync(file.subarray(start, start + size), { maxOutputLength: inflated });
  if (text.length !== inflated || crc32(text) !== file.readUInt32LE(14)) throw bad();
  return text;
}

export function topicMask(tags: string): number {
  let bits = 0;
  for (const tag of tags.split(";")) {
    if (!tag || tag.length > 120) continue;
    for (const section of names) {
      if (rules[section].test(tag)) bits |= sectionBit(section);
    }
  }
  return bits;
}

export function readKnowledge(file: Buffer, at: number): Batch {
  const body = csv(file, at);
  const collected = new Map<string, number>();
  const places = new Map<string, PlaceHint[]>();
  let mentions = 0;
  const expected = stamp(at);
  for (let start = 0; start < body.length;) {
    const nl = body.indexOf(10, start);
    const end = nl < 0 ? body.length : nl;
    // GKG 2.1 columns 2/3 give the batch and source collection. Column 5
    // identifies the document and column 8 contains its unique themes.
    const fields = body.toString("utf8", start, Math.min(start + 131_072, end)).split("\t", 11);
    start = end + 1;
    const url = fields[4];
    if (fields.length < 9 || fields[1] !== expected || fields[2] !== "1" ||
        !url || url.length > 4096 || !/^https?:\/\//u.test(url)) continue;
    const id = idOf(url);
    collected.set(id, (collected.get(id) ?? 0) | topicMask(fields[7] ?? ""));
    if (fields[9] && mentions < 24_000) {
      const hints = placeHints(fields[9]);
      if (hints.length) places.set(id, hints);
      mentions += hints.length;
    }
  }
  return { at, entries: [...collected], places: [...places] };
}

/** GKG has a separate release schedule. Its timestamp denotes the end
 * of a quarter hour, which may still be ahead of the current clock.
 * Never follow a manifest URL or probe future files based on GAL. */
export async function announcedKnowledge(now: number, request = fetch): Promise<number | null> {
  try {
    const prefix = await announcement(endpoint + "lastupdate.txt", request);
    const token = /^\d+ [a-f0-9]{32} https?:\/\/data\.gdeltproject\.org\/gdeltv2\/(\d{14})\.gkg\.csv\.zip\r?$/imu.exec(prefix)?.[1];
    const current = Math.floor(now / QUARTER) * QUARTER;
    for (const at of [current + QUARTER, current, current - QUARTER]) {
      if (token === stamp(at)) return at;
    }
  } catch { /* Unavailable announcements fall back to closed quarters. */ }
  return null;
}

/** Cache a bounded, rotating set of compact topic batches in the archive.
 * Run in the ingestion worker. The main article feed never waits on tags. */
export class KnowledgeFeed {
  private readonly store: Pick<Store, "note" | "setNote">;
  private readonly send: (index: Knowledge) => void;
  private readonly get: GetFile;
  private readonly batches = new Map<number, Batch>();
  private readonly retry = new Map<number, number>();
  private running = false;

  constructor(store: Pick<Store, "note" | "setNote">, send: (index: Knowledge) => void, get: GetFile = download) {
    this.store = store;
    this.send = send;
    this.get = get;
  }

  private publish(): void {
    const topics = new Map<string, number>();
    const places = new Map<string, PlaceHint[]>();
    for (const batch of this.batches.values()) {
      for (const [id, mask] of batch.entries) topics.set(id, (topics.get(id) ?? 0) | mask);
      for (const [id, hints] of batch.places ?? []) if (!places.has(id)) places.set(id, hints);
    }
    this.send({ latest: Math.max(0, ...this.batches.keys()), batches: this.batches.size, topics, places });
  }

  async refresh(now = Date.now()): Promise<void> {
    const next = Math.floor(now / QUARTER) * QUARTER + QUARTER;
    const announced = this.batches.has(next) ? next : await announcedKnowledge(now);
    await this.update(now, announced);
  }

  async update(now = Date.now(), announced: number | null = null): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const current = Math.floor(now / QUARTER) * QUARTER;
      const latest = announced && announced % QUARTER === 0 && Math.abs(announced - current) <= QUARTER ? announced : current;
      let changed = false;
      for (const at of this.batches.keys()) if (at < latest - WINDOW) {
        this.batches.delete(at);
        changed = true;
      }
      for (const [at, until] of this.retry) if (at < latest - WINDOW || now >= until) this.retry.delete(at);
      const key = (at: number) => "gkg-1-" + (at / QUARTER % 64);
      const missing: number[] = [];
      for (let at = latest; at >= latest - WINDOW; at -= QUARTER) {
        if (this.batches.get(at)?.places || this.retry.has(at)) continue;
        const note = this.store.note(key(at));
        if (note) {
          try {
            const old: Batch = JSON.parse(gunzipSync(note, { maxOutputLength: 8 * 1024 ** 2 }).toString("utf8"));
            if (old.at === at && Array.isArray(old.entries)) {
              // Serve earlier topic-only caches immediately while filling
              // the newly added geographic field once per interval.
              this.batches.set(at, old);
              changed = true;
              if (Array.isArray(old.places)) continue;
            }
          } catch { /* A bad cache entry can be fetched again. */ }
        }
        missing.push(at);
      }
      if (changed) this.publish();
      const remaining = missing.values();
      let loaded = 0;
      const backfill = async () => {
        for (const at of remaining) {
          try {
            const bytes = await this.get(endpoint + stamp(at) + ".gkg.csv.zip");
            if (!bytes) {
              if (latest - at > HOUR) this.retry.set(at, now + HOUR);
              continue;
            }
            const batch = readKnowledge(bytes, at);
            this.store.setNote(key(at), gzipSync(JSON.stringify(batch)));
            this.batches.set(at, batch);
            if (++loaded === 4 && missing.length > 8) this.publish();
          } catch {
            // The next feed refresh can retry without delaying headlines.
            this.retry.set(at, now + (latest - at > HOUR ? HOUR : QUARTER));
          }
        }
      };
      await Promise.all([backfill(), backfill()]);
      if (loaded) this.publish();
    } finally {
      this.running = false;
    }
  }
}
