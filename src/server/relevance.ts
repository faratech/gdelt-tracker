import { plainWords } from "../shared/query.ts";

/**
 * Score a headline from 0 to 10. GDELT's article list has no body text, so the
 * headline is all there is: the words together, as they were typed, score 10, and
 * otherwise the score is the share of them that appear.
 */
export function relevance(title: string, keyword: string): number {
  return scorer(keyword)(title);
}

/** Prepare the constant part of a query once for the entire result set. */
export function scorer(keyword: string): (title: string) => number {
  const phrase = fold(keyword.replace(/["()]/g, " ").replace(/\b(OR|AND)\b|(?<=^|\s)-\S+/g, " "));
  if (phrase === "") return () => 0;
  const terms = [...new Set(plainWords(phrase))];
  return (title) => {
    const haystack = fold(title);
    if (haystack.includes(phrase)) return 10;
    const hits = terms.filter((term) => haystack.includes(term)).length;
    return terms.length ? Math.round((hits / terms.length) * 8) : 0;
  };
}

function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
