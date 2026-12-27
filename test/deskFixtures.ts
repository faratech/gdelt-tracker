import { idOf } from "../src/shared/links.ts";
import type { NewsReport, ReportBody, ReportSource } from "../src/shared/reports.ts";
import type { Article } from "../src/shared/types.ts";
import type { Evidence } from "../src/server/desk/evidence.ts";

export const at = Date.UTC(2026, 10, 2, 16);
export const article = (i: number, title = "Ferry service resumes after repairs to harbour bridge"): Article => ({
  url: `https://outlet${i}.example/ferry-${i}`, domain: `outlet${i}.example`, title, summary: "Officials reopened the crossing on Monday.",
  image: null, country: "Canada", language: "English", relevance: 0, seenAt: at + i,
});

export const reference = (a: Article): ReportSource => ({
  id: idOf(a.url), url: a.url, title: a.title, domain: a.domain, seenAt: a.seenAt, publishedAt: null, access: "article",
});

export const pageText = (a: Article): string[] => Array.from({ length: 5 }, (_, i) =>
  `Shipyard officials at ${a.domain} reviewed Monday's inspection and scheduled a visit on Friday. ${a.domain} received the report from port ${a.domain} in time for the afternoon crossing from ${a.domain} at pier ${i}.`);

export function evidence(a: Article): Evidence {
  return { source: reference(a), text: pageText(a).join("\n"), fingerprint: `evidence-${a.domain}` };
}

export const headline = "Repairs allow passenger ferries to return to the harbour";
export const submission = () => ({
  headline,
  happened: [
    { text: "Passengers returned to the town harbour on Monday after crews completed work on the bridge used to board the island ferry. The port authority reopened the gate for pedestrians and announced the first departures.", sources: [1, 2] },
    { text: "The damaged railings had forced the company to divert passengers to another town. The ferry operator said local engineers had approved a return to normal service following their inspection of the repairs.", sources: [2] },
  ],
  matters: [{ text: "The closure had left residents with a much longer journey to school and work. A direct crossing from the town allows commuters to avoid the winding road to the alternative terminal.", sources: [1] }],
  next: [{ text: "Crews are due back on Friday to inspect the sea wall. Until that work ends, the harbour authority has asked small boats to approach the passenger terminal from the east.", sources: [2] }],
});

export const bodyFor = (sources: ReportSource[], title = headline): ReportBody => {
  const draft = submission();
  const cite = (p: { text: string; sources: number[] }) => ({ text: p.text, sources: [...new Set(p.sources.map((i) => (sources[i - 1] ?? sources[0]!).id))] });
  return { headline: title, happened: draft.happened.map(cite), matters: draft.matters.map(cite), next: draft.next.map(cite) };
};

export function sampleReport(id: string | null = "harbour"): NewsReport {
  const sources = [reference(article(1)), reference(article(2))];
  return { id, ...bodyFor(sources), version: 1, sources, publishedAt: at, updatedAt: at, checkedAt: at, updates: [] };
}

export function decisionResponse(cases: Record<string, { claim: string }>, rejected: string[] = []) {
  return Object.fromEntries(Object.entries(cases).map(([id, { claim }]) => {
    const control = claim.includes("approved the museum");
    const detail = rejected.find((term) => claim.includes(term));
    if (!control && !detail) return [id, "supported"];
    return [id, {
      verdict: "hold", phrase: control ? "approved the museum" : detail, problem: control ? "Museum vote was postponed." : `Evidence omits "${detail}": the claim overstates it.`,
      fix: control ? "Remove museum approval." : `Remove or correct the detail about ${detail}.`,
    }];
  }));
}
