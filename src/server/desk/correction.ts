import { paragraphsOf, type NewsReport, type ReportSource } from "../../shared/reports.ts";
import type { Edition } from "./editions.ts";
import { collectEvidence } from "./evidence.ts";
import type { Read } from "./reading.ts";
import { parseDraft } from "./writer.ts";

/** Operator-only corrections retain the permanent link and identify
 * exactly what was wrong in a public, sourced note. Input uses the source
 * numbers in the existing edition or the explicit ordered subset. Never accept new URLs or silently
 * renumber a missing source. */
export async function correctEdition(
  current: Edition, revision: unknown, read: Read, now = Date.now(), sourceIds?: string[],
): Promise<Edition> {
  const { report } = current;
  if (!report.id || now <= report.updatedAt) throw new Error("This edition cannot be corrected.");
  const ids = sourceIds ?? report.sources.map((s) => s.id);
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) throw new Error("Invalid source list.");
  const selected = ids.map((id) => {
    const source = report.sources.find((s) => s.id === id);
    if (!source) throw new Error("Unknown source.");
    return source;
  });
  const evidence = await collectEvidence(selected.map((s) => ({
    ...s, publishedAt: s.publishedAt ?? undefined, summary: "", language: "", country: "", image: null, relevance: 0,
  })), read);
  const ordered = selected.map((s) => {
    const match = evidence.find((e) => e.source.id === s.id);
    if (!match || (match.source.access !== "article" && match.source.access !== "passages")) {
      throw new Error(`Unable to recheck source ${report.sources.indexOf(s) + 1}. Nothing was changed.`);
    }
    return match;
  });
  const checked = parseDraft(JSON.stringify(revision), ordered, report, new Set(report.sources.map((s) => s.id)));
  if (!checked?.change) throw new Error("Both corrected text and a sourced correction note are required.");
  const { body, change } = checked;
  const used = new Set(paragraphsOf(body).flatMap((p) => p.sources));
  const sources = ordered.map((e) => e.source);
  const supporting = (s: ReportSource) => change.sources.includes(s.id);
  const prior = report.sources.filter((s) => !used.has(s.id) && !supporting(s));
  const corrected: NewsReport = {
    ...body, id: report.id, ...(report.subjects && { subjects: report.subjects }), ...(report.slug && { slug: report.slug }), sources: sources.filter((s) => used.has(s.id)),
    publishedAt: report.publishedAt, updatedAt: now, checkedAt: now, version: report.version + 1,
    updates: [{ correction: true, at: now, text: "Correction. " + change.text, sources: sources.filter(supporting), ...(prior.length && { earlierSources: prior }) }, ...report.updates],
  };
  return { ...current, report: corrected, fingerprints: {
    ...current.fingerprints, ...Object.fromEntries(ordered.map(({ source, fingerprint }) => [source.id, fingerprint])),
  } };
}
