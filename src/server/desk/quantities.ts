const small = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
export function figures(s: string): string[] {
  const plain = s.toLowerCase().replace(/(\d),(?=\d{3}\b)/gu, "$1").replace(/\bone (?:of|another)\b/gu, "");
  const numbers: string[] = plain.match(/\d+(?:\.\d+)?/gu) ?? [];
  for (const word of plain.match(/[a-z]+/gu) ?? []) {
    const number = small.indexOf(word);
    if (number >= 0) numbers.push(String(number));
  }
  return numbers;
}

// Matching digits alone would let a total be described as a daily rate, or
// let a percentage and a financial amount be exchanged between two sources.
const amount = /(?:[$€£₹]\s*|(?:USD|EUR|GBP|INR)\s+)?\b(\d+(?:\.\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b(?:[-\s]+(thousand|million|billion|trillion)\b)?(?:\s*(%|per\s*cent(?:age points?)?\b|dollars?\b|euros?\b|pounds?\b|rupees?\b|usd\b|eur\b|gbp\b|inr\b))?/giu;
const periods: Record<string, string> = {
  hourly: "hour", daily: "day", weekly: "week", monthly: "month", yearly: "year", annual: "year", annually: "year",
};

// Checking digits alone lets an old deadline become "noon", or turns
// 6 a.m. into 6 p.m. Treat a clock reading as a unit, including its minutes.
const clocks = /\b(?:(noon|midday|midnight)|(1[0-2]|0?[1-9]|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?::([0-5]\d))?[ \t]*([ap])\.?m|([01]?\d|2[0-3]):([0-5]\d))\b/giu;
const weekdays = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b/giu;
const calendar = /\b(?:(3[01]|[12]\d|0?[1-9])(?:st|nd|rd|th)?[ \t]+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:\.?[ \t]+(3[01]|[12]\d|0?[1-9])(?:st|nd|rd|th)?\b)?/giu;

// "Eleven years later" may refer to a different starting point from
// the only year the article mentions. An explicit anchor requires the
// same duration, direction and anchor in a single cited passage.
const anchored = /\b(\d{1,4}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)[ -](year|month|week|day)s? (before|after|since) (?:[\p{L}’'-]+ ){0,7}((?:18|19|20)\d{2})\b/giu;
function times(text: string, values: string[]): string {
  for (const [, count, unit, direction, year] of text.matchAll(anchored)) {
    values.push(`interval:${figures(count!)[0]}:${unit!.toLowerCase()}:${direction!.toLowerCase()}:${year}`);
  }
  for (const [, day] of text.matchAll(weekdays)) values.push("weekday:" + day!.toLowerCase());
  for (const [, before, month, after] of text.matchAll(calendar)) {
    if (before || after) values.push("date:" + month!.slice(0, 3).toLowerCase() + ":" + Number(before ?? after));
  }
  return text.replace(clocks, (_, name?: string, hour?: string, minute?: string, period?: string, h24?: string, m24?: string) => {
    const hours = name ? (name.toLowerCase() === "midnight" ? 0 : 12) : h24 ? Number(h24)
      : Number(figures(hour!)[0]) % 12 + (period!.toLowerCase() === "p" ? 12 : 0);
    values.push("clock:" + hours + ":" + (minute ?? m24 ?? "00"));
    return " ";
  });
}

// Keep the kind of harm and the reporter's level of precision together.
// "Killed at least three and injured seven" cannot establish three
// injuries, exactly three deaths or a death toll of seven.
const count = String.raw`(?:(at least|no fewer than|more than|over|above|nearly|almost|just under|up to|as many as|at most|about|around|approximately|roughly|some|fewer than|less than|under) )?(\d+(?:,\d{3})*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b(?![,.]\d|[- ]years?[- ]old)`;
const harmFirst = new RegExp(String.raw`\b(kill(?:s|ed|ing)?|injur(?:e[sd]?|ing)|wound(?:s|ed|ing)?|death (?:toll|count)|injury toll|fatalities|deaths|injuries) (?:(?:rose to|of|stood at|reached|to|at(?! (?:least|most))) )?${count}`, "giu");
const implicitToll = new RegExp(String.raw`\b(?<!injury )(?<!death )toll (?:at(?! (?:least|most))|of|rose to|reached) ${count}`, "giu");
const countFirst = new RegExp(String.raw`\b${count} (?:more |other )?(?:(?:people|persons?|residents?|civilians?|children|men|women|passengers?|workers?|others) )?(?:(?:were|was|are|is|have been|has been|reported|confirmed|seriously|badly|critically) ){0,2}(dead|died|deaths?|fatalities|killed|wounded|injured|injuries)\b`, "giu");
function toll(harm: string, estimate: string | undefined, amount: string): string {
  const type = /injur|wound/iu.test(harm) ? "injured" : "dead";
  const bound = !estimate ? "exact" : /^(?:at least|no fewer than)$/iu.test(estimate) ? "minimum"
    : /^(?:over|above|more than)$/iu.test(estimate) ? "above"
    : /^(?:nearly|almost|just under)$/iu.test(estimate) ? "nearly"
    : /^(?:up to|as many as|at most)$/iu.test(estimate) ? "maximum"
    : /^(?:under|less than|fewer than)$/iu.test(estimate) ? "below" : "about";
  return `${type}:${bound}:${figures(amount)[0]}`;
}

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
  const values: string[] = [];
  const rest = times(text, values);
  values.push(...figures(rest));
  for (const [, harm, estimate, value] of rest.matchAll(harmFirst)) values.push(toll(harm!, estimate, value!));
  for (const [, estimate, value, harm] of rest.matchAll(countFirst)) values.push(toll(harm!, estimate, value!));
  if (rest.toLowerCase().includes("toll")) for (const paragraph of rest.split("\n")) {
    if (!/\b(?:dead|deaths?|killed|died|bodies)\b/iu.test(paragraph)) continue;
    for (const [, estimate, value] of paragraph.matchAll(implicitToll)) values.push(toll("dead", estimate, value!));
  }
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
