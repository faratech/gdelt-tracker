import { unsupportedMilestones } from "./milestones.ts";

/** Check the relationship between a named person and a role. Merely
 * finding the name and office somewhere in a report is not sufficient. */
const offices = /\b((?:(?:former|interim|acting|incoming|outgoing|deputy|vice)\s+)?(?:opposition leader|party leader|prime minister|foreign minister|defen[cs]e minister|finance minister|president(?:-elect)?|governor|mayor|secretary of state|chief executive(?: officer)?|CEO|head coach))\b/giu;
const nameAfter = /^(?:,?\s+)((?:\p{Lu}[\p{L}’'-]+|[A-Z]\.)(?: (?:\p{Lu}[\p{L}’'-]+|[A-Z]\.|(?:al|el)-\p{Lu}[\p{L}’'-]+)){0,3})/u;
const normalize = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/\bchief executive(?: officer)?\b/gu, "ceo").replace(/\bdefence\b/gu, "defense")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const quotes = (text: string) => [...text.matchAll(/["“]([^"“”\n]{8,300})["”]/gu)].map((m) => m[1]!);

function pairings(text: string): { phrase: string; role: string; name: string }[] {
  const results = [];
  for (const match of text.matchAll(offices)) {
    const following = text.slice(match.index + match[0].length);
    const name = nameAfter.exec(following)?.[1]?.replace(/[’']s$/u, "");
    if (!name || /^(?:The|On|In|At|As|For|After|Before|During|Of|And|To|Is|Was|Says|Said|Will|Has|Who)\b/u.test(name)) continue;
    results.push({ phrase: match[0] + " " + name, role: normalize(match[0]), name: normalize(name) });
  }
  return results;
}

export function unsupportedAttribution(text: string, cited: string[]): string[] {
  const issues = unsupportedMilestones(text, cited);
  for (const phrase of quotes(text)) {
    if (phrase.split(/\s+/u).length < 3) continue;
    const exact = normalize(phrase);
    if (!cited.some((source) => quotes(source).some((quote) => ` ${normalize(quote)} `.includes(` ${exact} `)))) issues.push(phrase);
  }
  for (const { phrase, role, name } of pairings(text)) {
    const surname = name.split(" ").at(-1)!;
    const supported = cited.some((source) => {
      const words = " " + normalize(source) + " ";
      if (!words.includes(" " + name + " ")) return false;
      if (pairings(source).some((p) => p.role === role && p.name.split(" ").at(-1) === surname)) return true;
      // Also accept the office given immediately after a name in
      // apposition. Country modifiers such as "the French" are common.
      const reverse = new RegExp(` ${surname} (?:the )?(?:(?!former |deputy |vice |acting |interim )[\\p{L}]{2,18} )?${role} `, "u");
      return reverse.test(words);
    });
    if (!supported) issues.push(phrase);
  }
  return issues;
}
