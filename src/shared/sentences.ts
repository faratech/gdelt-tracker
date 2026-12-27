const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en", { granularity: "sentence" }) : undefined;
const month = /\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.$/iu;
const weekday = /^(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)\b/iu;

function continues(before: string, after: string): boolean {
  if (month.test(before) && /^\d{1,2}\b/u.test(after)) return true;
  if (/\b[ap]\.m\.$/iu.test(before)) return weekday.test(after) || /^(?:[ECMP][SD]T|GMT|UTC)\b/u.test(after);
  if (/\b(?:U\.S|U\.K)\.$/u.test(before)) {
    return !/^(?:A|An|The|It|They|We|He|She|This|That|But|In|On|After|Before|There)\b/u.test(after);
  }
  return /\b(?:Mr|Mrs|Ms|Dr|Prof|St|Gen|Sen|Rep|Gov|[A-Z])\.$/u.test(before);
}

/** Keep the display lead and fact-check cases aligned. Preserve original
 * spaces so a caller can take the first sentence by its exact length. */
export function reportSentences(text: string): string[] {
  if (!segmenter) return [text];
  const result: string[] = [];
  for (const { segment } of segmenter.segment(text)) {
    const prior = result.at(-1);
    if (prior && continues(prior.trimEnd(), segment.trimStart())) result[result.length - 1] += segment;
    else result.push(segment);
  }
  return result;
}
