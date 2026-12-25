import type { Story } from "../shared/stories.ts";
import type { Article } from "../shared/types.ts";
import { storage } from "./dom.ts";

const ids = new Map<string, string>();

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
    ids.set(url, id);
  }
  return id;
}

/** The story with a report of this name. Any report will do, as a story can gain an earlier first one. */
export const storyWith = (stories: Story[], id: string): Story | undefined => stories.find((s) => s.articles.some((a) => idOf(a.url) === id));

function stored(key: string): unknown {
  try {
    return JSON.parse(storage.get(key) ?? "null");
  } catch {
    return null;
  }
}

const MAX_READ = 500;
/** Reports noted of each story, so that it is known again when it is grouped a little differently. */
const NOTED = 6;
type Note = [ids: string[], upTo: number];

const isNote = (note: unknown): note is Note => Array.isArray(note) && Array.isArray(note[0]) && note[0].every((id) => typeof id === "string") && typeof note[1] === "number";

/** The stories opened in this browser, and how far each had got. */
export class ReadStories {
  private notes: Note[] = [];
  private readonly upTo = new Map<string, number>();

  constructor() {
    this.reload();
  }

  reload(): void {
    const list = stored("read");
    this.notes = Array.isArray(list) ? list.filter(isNote).slice(0, MAX_READ) : [];
    this.index();
  }

  mark({ articles, lead }: Story): void {
    const some = articles.filter((_, i) => i % Math.ceil(articles.length / (NOTED - 2)) === 0);
    const known = [...new Set([lead, ...some, ...articles.slice(-1)].map((a) => idOf(a.url)))];
    const names = new Set(known);
    this.notes = [[known, newest(articles)] as Note, ...this.notes.filter(([old]) => !old.some((id) => names.has(id)))].slice(0, MAX_READ);
    this.index();
    storage.set("read", JSON.stringify(this.notes));
  }

  /** How many reports have come since the story was opened, or null if it never was. */
  gained(articles: Article[]): number | null {
    let upTo = -1;
    for (const { url } of articles) upTo = Math.max(upTo, this.upTo.get(idOf(url)) ?? -1);
    return upTo < 0 ? null : articles.filter((a) => (a.seenAt ?? 0) > upTo).length;
  }

  private index(): void {
    this.upTo.clear();
    for (const [names, upTo] of this.notes) for (const id of names) this.upTo.set(id, upTo);
  }
}

const newest = (articles: Article[]): number => Math.max(0, ...articles.map((a) => a.seenAt ?? 0));

export type Choice = "prefer" | "hide";

/** Outlets to put first, and outlets to leave out. */
export class Outlets {
  private choices = new Map<string, Choice>();

  constructor() {
    this.reload();
  }

  reload(): void {
    const list = stored("outlets");
    const valid = (e: unknown): e is [string, Choice] => Array.isArray(e) && typeof e[0] === "string" && (e[1] === "prefer" || e[1] === "hide");
    this.choices = new Map(Array.isArray(list) ? list.filter(valid) : []);
  }

  all(choice: Choice): string[] {
    return [...this.choices].filter(([, c]) => c === choice).map(([domain]) => domain).sort();
  }

  /** What was chosen for an outlet, or for the site it is part of. */
  of(domain: string): Choice | null {
    if (this.choices.size === 0) return null;
    for (let name = domain; name.includes("."); name = name.slice(name.indexOf(".") + 1)) {
      const choice = this.choices.get(name);
      if (choice) return choice;
    }
    return null;
  }

  set(domain: string, choice: Choice | null): void {
    if (choice) this.choices.set(domain, choice);
    else this.choices.delete(domain);
    storage.set("outlets", JSON.stringify([...this.choices]));
  }
}
