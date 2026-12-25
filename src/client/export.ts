import type { Article } from "../shared/types.ts";

/** An article with its English headline, if there is one. */
export type ExportedArticle = Article & {
  titleEnglish: string | null;
  /** The headline of the story it belongs to. */
  story: string;
};

const COLUMNS = ["title", "titleEnglish", "summary", "url", "domain", "country", "language", "seenAt", "relevance", "story"] as const;

/**
 * Format one CSV field. Text a spreadsheet would run as a formula gets a
 * leading apostrophe; text with quotes, commas or line breaks is quoted.
 */
export function csvField(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const isoTime = (time: number | null): string | null =>
  time === null ? null : new Date(time).toISOString();

export function toCsv(articles: ExportedArticle[]): string {
  const rows = articles.map((a) =>
    COLUMNS.map((c) => csvField(c === "seenAt" ? isoTime(a.seenAt) : a[c])).join(","),
  );
  // The byte order mark makes Excel read the file as UTF-8.
  return `\ufeff${[COLUMNS.join(","), ...rows].join("\r\n")}\r\n`;
}

export function toJson(articles: ExportedArticle[]): string {
  return JSON.stringify(articles.map((a) => ({ ...a, seenAt: isoTime(a.seenAt) })), null, 2);
}

export function fileName(q: string, timespan: string, extension: string): string {
  const slug = q.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `gdelt-${slug || "search"}-${timespan}.${extension}`;
}

export function download(name: string, type: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
