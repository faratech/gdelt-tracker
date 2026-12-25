import { findCountry } from "../shared/countries.ts";
import { keywordProblem, paramsFromQuery, queryKey, type SearchQuery } from "../shared/query.ts";
import { isTimespan } from "../shared/time.ts";
import type { CountsResponse } from "../shared/types.ts";
import { storage } from "./dom.ts";

export interface Saved {
  query: SearchQuery;
  /** The newest article shown when this search was last looked at. */
  seen: number;
  /** Articles since then. Null if not known. */
  fresh: number | null;
}

export const MAX_SAVED = 20;
const KEY = "saved";

/** Searches kept in this browser, newest first. */
export class SavedSearches {
  private list: Saved[] = read();
  onChange: () => void = () => undefined;

  constructor() {
    // Another tab may change them.
    window.addEventListener("storage", (event) => {
      if (event.key !== KEY) return;
      this.list = read();
      this.onChange();
    });
  }

  all(): readonly Saved[] {
    return this.list;
  }

  find(query: SearchQuery): Saved | undefined {
    const key = queryKey(query);
    return this.list.find((s) => queryKey(s.query) === key);
  }

  /** Save a search, or forget it. Returns false if there is no room. */
  toggle(query: SearchQuery, seen: number): boolean {
    const known = this.find(query);
    if (!known && this.list.length >= MAX_SAVED) return false;
    this.list = known ? this.list.filter((s) => s !== known) : [{ query, seen, fresh: 0 }, ...this.list];
    this.write();
    return true;
  }

  /** Note what has been shown, so that only newer articles count as new. */
  markSeen(query: SearchQuery, seen: number): void {
    const known = this.find(query);
    if (!known || (known.seen >= seen && known.fresh === 0)) return;
    known.seen = Math.max(known.seen, seen);
    known.fresh = 0;
    this.write();
  }

  async count(): Promise<void> {
    if (this.list.length === 0) return;
    const asked = [...this.list];
    const params = new URLSearchParams();
    for (const { query, seen } of asked) {
      const search = paramsFromQuery(query);
      search.set("since", String(seen));
      params.append("s", String(search));
    }
    const response = await fetch(`/api/counts?${params}`).catch(() => null);
    if (!response?.ok) return;
    const { counts } = (await response.json()) as CountsResponse;
    asked.forEach((saved, i) => (saved.fresh = counts[i] ?? null));
    this.onChange();
  }

  private write(): void {
    storage.set(KEY, JSON.stringify(this.list.map(({ query, seen }) => [String(paramsFromQuery(query)), seen])));
    this.onChange();
  }
}

/** Read what is stored, dropping anything unusable. */
function read(): Saved[] {
  let stored: unknown;
  try {
    stored = JSON.parse(storage.get(KEY) ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(stored)) return [];
  return stored.slice(0, MAX_SAVED).flatMap((entry: unknown): Saved[] => {
    const [address, seen] = Array.isArray(entry) ? (entry as unknown[]) : [];
    if (typeof address !== "string" || typeof seen !== "number") return [];
    const params = new URLSearchParams(address);
    const q = params.get("q") ?? "";
    const timespan = params.get("timespan");
    if (keywordProblem(q) || !isTimespan(timespan)) return [];
    return [{ query: { q, timespan, country: findCountry(params.get("country")) ?? null }, seen, fresh: null }];
  });
}
