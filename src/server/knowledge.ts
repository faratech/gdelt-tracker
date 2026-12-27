import { crc32, gzipSync, gunzipSync, inflateRawSync } from "node:zlib";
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
  /** Only a URL identifier and section votes. No source text or entities. */
  topics: Map<string, number>;
}

type Batch = { at: number; entries: [string, number][] };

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
  const expected = stamp(at);
  for (let start = 0; start < body.length;) {
    const nl = body.indexOf(10, start);
    const end = nl < 0 ? body.length : nl;
    // GKG 2.1 columns 2/3 give the batch and source collection. Column 5
    // identifies the document and column 8 contains its unique themes.
    const fields = body.toString("utf8", start, Math.min(start + 131_072, end)).split("\t", 9);
    start = end + 1;
    const url = fields[4];
    if (fields.length !== 9 || fields[1] !== expected || fields[2] !== "1" ||
        !url || url.length > 4096 || !/^https?:\/\//u.test(url)) continue;
    const id = idOf(url);
    collected.set(id, (collected.get(id) ?? 0) | topicMask(fields[7] ?? ""));
  }
  return { at, entries: [...collected] };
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
    for (const { entries } of this.batches.values()) {
      for (const [id, mask] of entries) topics.set(id, (topics.get(id) ?? 0) | mask);
    }
    this.send({ latest: Math.max(0, ...this.batches.keys()), batches: this.batches.size, topics });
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
        if (this.batches.has(at) || this.retry.has(at)) continue;
        const note = this.store.note(key(at));
        if (note) {
          try {
            const old: Batch = JSON.parse(gunzipSync(note, { maxOutputLength: 4 * 1024 ** 2 }).toString("utf8"));
            if (old.at === at && Array.isArray(old.entries)) {
              this.batches.set(at, old);
              changed = true;
              continue;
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
