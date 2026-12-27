import { milestones } from "./milestones.ts";

export interface CopyNote {
  concern: string;
  required: boolean;
  mayDelete?: boolean;
}

const stop = new Set(("a an ago and are as at be been being both by can could did do does for from had has have he her here his how in into is it its last of on or over said she that the their them there these they this those to was were what when where which who will with would").split(" "));
const generic = /\b(?:this|the (?:move|decision|sale|incident|event|development|result|case|deal|announcement|situation)) (?:serves as a reminder|highlights|underscores|demonstrates|shows the importance of|reflects the growing)\b|\b(?:it remains to be seen|only time will tell|in (?:an|the) ever[- ]changing|as the situation (?:continues to )?(?:evolves|unfolds)|further updates are expected)\b/iu;
const amount = /[$€£¥₹]\s*[\d,.]+(?:\s*(?:million|billion|trillion))?|\b\d+(?:[.,]\d+)?\s*(?:%|per cent|percent\b)|\b[1-9]\d{0,2}[-–]\d{1,3}\b/giu;
const sentence = /[.!?](?:[’”'"])?\s+(?=\p{Lu})/u;
const terms = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !stop.has(word));

/** Catch broken list syntax and loops inside a single paragraph,
 * including a copied sentence with different spacing or punctuation. */
export function brokenPassage(text: string): boolean {
  if (text.includes("[") || text.includes("]")) return true;
  const words = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const phrases = new Set<string>();
  for (let i = 8; i <= words.length; i++) {
    const phrase = words.slice(i - 8, i).join(" ");
    if (phrases.has(phrase)) return true;
    phrases.add(phrase);
  }
  return false;
}

/** Do not compare the deck to the body here. Each must stand on its own.
 * Flag a recycled passage, a statistic used as filler across sections, or
 * a paragraph which contributes almost no new information. */
export function copyNotes(body: string[]): Map<string, CopyNote> {
  const notes = new Map<string, CopyNote>();
  const claims = new Map<string, number>();
  const prior: Set<string>[] = [];
  const vocabulary = new Set<string>();
  const pairs = new Set<string>();
  const phrasesUsed = new Map<string, number>();
  for (const [i, text] of body.entries()) {
    const tokens = terms(text);
    const words = new Set(tokens);
    const phrases = new Set([
      ...milestones(text).map((m) => m.key),
      ...(text.match(amount) ?? []).map((n) => n.toLowerCase().replace(/[,\s]/gu, "").replace(/\.$/u, "")),
    ]);
    for (let i = 5; i <= tokens.length; i++) phrases.add(tokens.slice(i - 5, i).join(" "));
    // A long name, chronology or casualty breakdown can survive a
    // superficial rewrite even when the other half of the paragraph is new.
    let repeated: [string, number] | undefined;
    for (let n = 8; n <= tokens.length; n++) {
      const phrase = tokens.slice(n - 8, n).join(" ");
      const earlier = phrasesUsed.get(phrase);
      if (earlier === undefined) phrasesUsed.set(phrase, i);
      else if (earlier !== i && !repeated) repeated = [phrase, earlier + 1];
    }
    const repeats = [];
    for (const phrase of phrases) {
      const seen = (claims.get(phrase) ?? 0) + 1;
      claims.set(phrase, seen);
      if (seen >= 3) repeats.push(phrase);
    }
    const near = words.size < 8 ? -1 : prior.findIndex((other) =>
      [...words].filter((w) => other.has(w)).length >= words.size * 0.8);
    // A paragraph can reassemble two earlier ones without being a
    // near copy of either. Preserve individual new facts when editing.
    const newWords = [...words].filter((word) => !vocabulary.has(word));
    const adjacent = new Set(tokens.slice(1).map((term, j) => tokens[j] + " " + term));
    const reused = [...adjacent].filter((phrase) => pairs.has(phrase)).length;
    const recycled = prior.length >= 2 && words.size >= 12 &&
      (newWords.length <= words.size * 0.2 || (newWords.length <= words.size * 0.4 && reused >= adjacent.size * 0.4));
    for (const pair of adjacent) pairs.add(pair);
    for (const word of words) vocabulary.add(word);
    prior.push(words);
    const distinct = near >= 0 ? [...words].filter((word) => !prior[near]!.has(word)) : [];
    if (brokenPassage(text)) {
      notes.set(text, { concern: "Remove stray formatting and repeated wording. Give the fact once in a complete sentence.", required: true });
    } else if (near >= 0) {
      const additions = distinct.length ? "Preserve distinct details including " + distinct.slice(0, 6).join(", ") + "." : "Keep only genuinely new facts.";
      notes.set(text, {
        concern: `Repeats paragraph ${near + 1}. ${additions}`, required: true,
        mayDelete: !distinct.length && !/\b(?:no|not|but|denied|disputed|instead|however|although|yet|correction)\b/iu.test(text),
      });
    } else if (recycled) {
      const extra = newWords.length ? " Keep only new details involving " + newWords.join(", ") + "." : "";
      notes.set(text, {
        concern: "This combines earlier paragraphs without advancing the story." + extra,
        required: true,
      });
    } else if (repeated) {
      const [phrase, paragraph] = repeated;
      notes.set(text, {
        concern: `Move beyond paragraph ${paragraph}. Use a shorter reference and keep only new facts about: ${phrase}`,
        required: true,
      });
    } else if (repeats.length) {
      notes.set(text, { concern: `Already used twice. Omit this detail here: ${repeats[0]}`, required: true });
    } else if (generic.test(text)) {
      notes.set(text, { concern: "Replace the generic takeaway with a specific effect, a named response or an unresolved decision.", required: true });
    } else if (text.split(/\s+/u).length > 80) {
      notes.set(text, { concern: "Tighten this long paragraph. Keep the main development and move other details to the relevant paragraphs.", required: false });
    } else if (text.split(sentence).some((s) => s.trim().split(/\s+/u).length > 37)) {
      notes.set(text, { concern: "Split the long sentence into shorter sentences. Put the main point first.", required: false });
    }
  }
  return notes;
}
