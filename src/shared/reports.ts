import { slugOf } from "./links.ts";

/** Public attribution only. The body of a publisher's page stays in memory on the server. */
export interface ReportSource {
  id: string;
  url: string;
  domain: string;
  title: string;
  seenAt: number | null;
  publishedAt: number | null;
  access: "article" | "passages" | "excerpt" | "headline";
}

export const accessLabel = { article: "Full article", passages: "Selected passages", excerpt: "Excerpt", headline: "Headline" };
export const sections = {
  happened: "What happened",
  matters: "Why it matters",
  next: "What’s next",
} as const;

export interface ReportParagraph {
  text: string;
  sources: string[];
}

export type ReportBody = Record<keyof typeof sections, ReportParagraph[]> & { headline: string };

export interface ReportUpdate {
  at: number;
  text: string;
  sources: ReportSource[];
}

export interface NewsReport extends ReportBody {
  /** Only public editions have a permanent address. */
  id: string | null;
  slug?: string;
  sources: ReportSource[];
  publishedAt: number;
  updatedAt: number;
  checkedAt: number;
  version: number;
  updates: ReportUpdate[];
}

/** Public list cards need only the lead, title and permanent address. */
export interface ReportPreview {
  id: string;
  slug?: string;
  headline: string;
  lead: string;
  version: number;
}

export const reportPath = (report: Pick<NewsReport, "id" | "headline" | "slug">): string =>
  report.id ? `/reports/${report.id}/${slugOf(report.slug ?? report.headline)}`.replace(/\/$/u, "") : "/reports";

export const fullCount = (sources: ReportSource[]) => sources.filter((s) => s.access === "article" || s.access === "passages").length;

export function basisOf(sources: ReportSource[]): string {
  const full = fullCount(sources);
  const other = sources.length - full;
  const read = `${full} source article${full === 1 ? "" : "s"}`;
  return other ? `${read} · ${other} additional source${other === 1 ? "" : "s"}` : read;
}
