/** A date can be present in a source and refer to the wrong action. In
 * particular a return to competition is different from a win, just as an
 * approval is distinct from an opening. Check explicit historical claims
 * against each cited text, without joining evidence across documents. */
const events: [string, RegExp][] = [
  ["victory", /\b(?:win|won|winning|victory|triumph)\b/iu],
  ["defeat", /\b(?:loss|defeat|lost|losing)\b/iu],
  ["closure", /\b(?:closure|closed|shut(?:down)?)\b/iu],
  ["opening", /\b(?:opening|opened|launch(?:ed)?)\b/iu],
  ["approval", /\b(?:approval|approved|authori[sz]ed)\b/iu],
  ["appearance", /\b(?:appearance|visit|visited|game|match|played|participation|start)\b/iu],
  ["election", /\b(?:election|vote|voted)\b/iu],
];
const marker = /\b(?:first|last|previous|prior|most recent|only)\b(?:[ -][\p{L}’-]+){1,6}? (?:(?:came |was |took place |occurred )?in|since) (?:early |late |mid-)?((?:1[89]|20)\d{2})\b/giu;

interface Milestone {
  text: string;
  key: string;
}

export function milestones(text: string): Milestone[] {
  const found = [];
  for (const match of text.matchAll(marker)) {
    const prefix = text.slice(Math.max(0, match.index - 32), match.index);
    const preceding = /\b(?:won|win|winning|lost|losing) (?:its |his |her |their |the )?$/iu.exec(prefix)?.[0] ?? "";
    const phrase = preceding + match[0];
    const action = events.find(([, pattern]) => pattern.test(phrase));
    if (action) found.push({ text: phrase, key: action[0] + ":" + match[1] });
  }
  return found;
}

export function unsupportedMilestones(text: string, cited: string[]): string[] {
  const proposed = milestones(text);
  if (!proposed.length) return [];
  const supported = new Set(cited.flatMap((s) => milestones(s).map((m) => m.key)));
  return proposed.filter((m) => !supported.has(m.key)).map((m) => m.text);
}
