import { plainWords } from "../shared/query.ts";

/**
 * Score a headline from 0 to 10. GDELT's article list has no body text, so the
 * headline is all there is: the words together, as they were typed, score 10, and
 * otherwise the score is the share of them that appear.
 */
export function relevance(title: string, keyword: string): number {
  const haystack = fold(title);
  const phrase = fold(keyword.replace(/["()]/g, " ").replace(/\b(OR|AND)\b|(?<=^|\s)-\S+/g, " "));
  if (phrase === "") return 0;
  if (haystack.includes(phrase)) return 10;
  const terms = [...new Set(plainWords(phrase))];
  const hits = terms.filter((term) => haystack.includes(term)).length;
  return Math.round((hits / terms.length) * 8);
}

function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
