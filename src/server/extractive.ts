import { idOf } from "../shared/links.ts";
import { headlineWords } from "../shared/stories.ts";
import type { Article, Briefing } from "../shared/types.ts";
import { NewsError } from "./gdelt.ts";

interface Passage {
  text: string;
  source: number;
  kind: "excerpt" | "headline";
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const cut = /…|\.{3}|(?:\s[-–—|]|[:,;])$/u;
const complete = /[.?!。！？।]["'’”»)]?$/u;
const abbreviation = /(?:\b(?:St|Dr|Mr|Mrs|Ms|Gov|Sen|Rep|Prof|Rev|Sgt|Lt|Gen|Capt|Maj|Jr|Sr|Mt|No|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)|\b[A-Z])\.$/u;
const fragment = /^(?:he|she|it|they|them|this|that|his|her|their|its|these|read more|click here)\b/iu;

/** The model sees only the public text. Preserve the entire headline as a
 * semantic anchor, even when it can't itself be a standalone takeaway. */
export function passages(sources: Article[]): Passage[] {
  const candidates: Passage[] = [];
  for (const [source, a] of sources.entries()) {
    const title = a.title.split(/\s+\|\s+|\s+[-–]\s+(?=.{1,70}\b(?:News|TV|Radio)\b)/u, 1)[0]!.trim() || a.title.trim();
    candidates.push({ source, kind: "headline", text: title.length > 480 ? title.slice(0, 479) + "…" : title });
    let added = 0;
    let prefix = "";
    for (const { segment } of sentences.segment(a.summary)) {
      const full = prefix + segment;
      prefix = "";
      const text = full.trim();
      // Intl.Segmenter can mistake a title or place for a sentence ending.
      if (abbreviation.test(text)) {
        prefix = full;
        continue;
      }
      if (text.length < 24 || text.length > 300 || !complete.test(text) || cut.test(text) || fragment.test(text)) continue;
      if (/https?:\/\/|(?:^|\s)(?:[A-Z]\.){1,3}$/u.test(text)) continue;
      candidates.push({ text, source, kind: "excerpt" });
      if (++added === 2) break;
    }
  }
  return candidates;
}

function overlap(left: Set<string>, right: Set<string>): number {
  let common = 0;
  for (const word of left) if (right.has(word)) common++;
  return common / Math.max(1, Math.min(left.size, right.size));
}

/** Maximal marginal relevance. Start with a representative fact and then
 * favor related but distinct details from other reports. The neural model
 * supplies similarities only. Output text and URLs always come from the
 * authorized articles, never from the model. */
export function extract(candidates: Passage[], sources: Article[], scores: unknown): Briefing {
  const n = candidates.length;
  if (!Array.isArray(scores) || scores.length !== n || scores.some((row) =>
    !Array.isArray(row) || row.length !== n || row.some((s) => typeof s !== "number" || !Number.isFinite(s) || Math.abs(s) > 1))) {
    throw new NewsError("upstream_failed", "Could not compare these reports. Please try again.");
  }
  const matrix = scores as number[][];
  const anchors = candidates.flatMap((p, i) => p.kind === "headline" ? [i] : []);
  const words = candidates.map((p) => headlineWords(p.text));
  const ranked = candidates.map((p, i) => {
    const row = matrix[i]!;
    const relevance = anchors.reduce((total, j) => total + row[j]!, 0) / anchors.length;
    const affinity = matrix[anchors[p.source]!]![0]!;
    const context = /^(?:the (?:incident|attack|decision|move|announcement|event) (?:comes|came|follows|occurred)|meanwhile|however|earlier|also)\b/iu.test(p.text);
    const score = 0.65 * relevance + 0.2 * row[0]! + 0.15 * affinity
      + (p.kind === "excerpt" ? 0.32 : 0) - (i === 0 ? 0.12 : 0);
    return { ...p, i, score, relevance, affinity, context };
  }).filter((p) => !cut.test(p.text) && p.text.length > 0 && p.affinity >= 0.35)
    .sort((a, b) => b.score - a.score);

  const chosen: typeof ranked = [];
  while (chosen.length < 3) {
    let best: typeof ranked[number] | undefined;
    let high = -Infinity;
    for (const p of ranked) {
      if (chosen.some((c) => p.source === c.source)) continue;
      if (chosen.length && (p.i === 0 || p.relevance < 0.3)) continue;
      if (chosen.length > 1 && p.kind === "headline") continue;
      if (chosen.length && p.kind === "headline" && chosen[0]?.kind === "excerpt" && p.score < 0.52) continue;
      const similar = Math.max(0, ...chosen.map((c) => matrix[p.i]![c.i]!));
      if (similar > (chosen.length > 1 ? 0.67 : 0.76) || chosen.some((c) => overlap(words[p.i]!, words[c.i]!) > 0.58)) continue;
      const value = p.score - 0.55 * similar - (!chosen.length && p.context ? 0.48 : 0);
      if (value > high) { best = p; high = value; }
    }
    if (!best) break;
    chosen.push(best);
  }
  if (!chosen.length) throw new NewsError("upstream_failed", "There isn’t enough complete text to summarize yet. Read the sources below.");
  return { points: chosen.map(({ text, kind, source }) => ({ text, kind, sources: [idOf(sources[source]!.url)] })) };
}
