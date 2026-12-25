/**
 * Score a headline from 0 to 10. GDELT's article list has no body text, so the
 * headline is all there is: the whole phrase scores 10, otherwise the score is
 * the share of the searched words that appear.
 */
export function relevance(title: string, keyword: string): number {
  const haystack = fold(title);
  const phrase = fold(keyword.replace(/["()]/g, " ").replace(/\b(OR|AND)\b/g, " "));
  if (phrase === "") return 0;
  if (haystack.includes(phrase)) return 10;
  const terms = [...new Set(phrase.split(" "))];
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
