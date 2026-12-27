import { figures } from "../openrouter.ts";

// Matching digits alone would let a total be described as a daily rate, or
// let a percentage and a financial amount be exchanged between two sources.
const amount = /(?:[$€£₹]\s*|(?:USD|EUR|GBP|INR)\s+)?\b(\d+(?:\.\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b(?:[-\s]+(thousand|million|billion|trillion)\b)?(?:\s*(%|per\s*cent(?:age points?)?\b|dollars?\b|euros?\b|pounds?\b|rupees?\b|usd\b|eur\b|gbp\b|inr\b))?/giu;
const periods: Record<string, string> = {
  hourly: "hour", daily: "day", weekly: "week", monthly: "month", yearly: "year", annual: "year", annually: "year",
};

function unit(phrase: string): string {
  if (/€|\b(?:eur|euros?)\b/iu.test(phrase)) return "eur";
  if (/\$|\b(?:usd|dollars?)\b/iu.test(phrase)) return "dollar";
  if (/£|\b(?:gbp|pounds?)\b/iu.test(phrase)) return "pound";
  if (/₹|\b(?:inr|rupees?)\b/iu.test(phrase)) return "rupee";
  if (/percentage points?/iu.test(phrase)) return "points";
  if (/%|per\s*cent/iu.test(phrase)) return "percent";
  return "";
}

/** Extra keys for explicit amounts and rates. Never perform exchange-rate,
 * time-period or magnitude conversions on the model's behalf. */
export function quantities(text: string): string[] {
  const values = figures(text);
  const normalized = text.toLowerCase().replace(/(\d),(?=\d{3}\b)/gu, "$1");
  let previous = 0;
  for (const match of normalized.matchAll(amount)) {
    const before = normalized.slice(Math.max(previous, match.index - 54), match.index);
    previous = match.index + match[0].length;
    const scale = match[2] ?? "";
    const currency = unit(match[0]);
    if (!currency && !scale) continue;
    const value = figures(match[1]!)[0]!;
    const key = `${value}:${scale}:${currency}`;
    values.push(key);
    const leading = /\b(hourly|daily|weekly|monthly|yearly|annual|annually)\b[^.,;!?\n]{0,38}$/u.exec(before)?.[1];
    const after = normalized.slice(previous, previous + 32);
    const trailing = /^\s*(?:(?:a|an|per|every|each)\s+|\/\s*)(hour|day|week|month|year)\b/u.exec(after)?.[1];
    const period = trailing || (leading && periods[leading]);
    if (period) values.push(`${key}/${period}`);
  }
  return values;
}
