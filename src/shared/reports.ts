import { slugOf } from "./links.ts";
import type { Section } from "./sections.ts";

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
  background: "Background",
  matters: "Why it matters",
  next: "What’s next",
} as const;

export interface ReportParagraph {
  text: string;
  sources: string[];
}

export type ReportBody = Record<Exclude<keyof typeof sections, "background">, ReportParagraph[]> & {
  /** Include context only when the reporting establishes it. */
  background?: ReportParagraph[];
  /** Event site or affected area, never the location of a publisher. */
  location?: ReportParagraph;
  headline: string;
  /** Older editions use their first cited paragraph as a standfirst. */
  summary?: ReportParagraph;
};

export const paragraphsOf = (report: ReportBody): ReportParagraph[] =>
  [...report.happened, ...(report.background ?? []), ...report.matters, ...report.next];

export interface ReportUpdate {
  correction?: true;
  earlierSources?: ReportSource[];
  at: number;
  text: string;
  sources: ReportSource[];
}

export interface NewsReport extends ReportBody {
  /** Only public editions have a permanent address. */
  id: string | null;
  slug?: string;
  /** News sections at publication, before live source groups change. */
  subjects?: Section[];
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
  location?: string;
  updatedAt: number;
  sourceCount: number;
  version: number;
}

/** Promote the existing lead for older editions without repeating or
 * dropping any of the original article text. Keep the citations with it. */
export function opening(report: ReportBody): { summary: ReportParagraph; happened: ReportParagraph[] } {
  if (report.summary) return { summary: report.summary, happened: report.happened };
  const [lead, ...happened] = report.happened;
  if (!lead) throw new Error("Missing lead");
  if (lead.text.length > 275 && typeof Intl.Segmenter === "function") {
    const sentences = new Intl.Segmenter("en", { granularity: "sentence" }).segment(lead.text);
    const first = sentences[Symbol.iterator]().next().value?.segment;
    if (first && first.trim().length >= 60 && first.length < lead.text.length) {
      happened.unshift({ ...lead, text: lead.text.slice(first.length).trim() });
      return { summary: { ...lead, text: first.trim() }, happened };
    }
  }
  return { summary: lead, happened };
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
