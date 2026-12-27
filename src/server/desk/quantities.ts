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

const priorWeekday = /\b(mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)(?:(?<!day)\.)?,?[ \t]*[(]?[ \t]*$/iu;
const followingWeekday = /^[ \t]*\((mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\.?\)/iu;
const days = "sunday monday tuesday wednesday thursday friday saturday".split(" ");
const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

// "Eleven years later" may refer to a different starting point from
// the only year the article mentions. An explicit anchor requires the
// same duration, direction and anchor in a single cited passage.
const anchored = /\b(\d{1,4}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)[ -](year|month|week|day)s? (before|after|since) (?:[\p{L}’'-]+ ){0,7}((?:18|19|20)\d{2})\b/giu;
function times(text: string, values: string[]): string {
  for (const [, count, unit, direction, year] of text.matchAll(anchored)) {
    values.push(`interval:${figures(count!)[0]}:${unit!.toLowerCase()}:${direction!.toLowerCase()}:${year}`);
  }
  for (const [, day] of text.matchAll(weekdays)) values.push("weekday:" + day!.toLowerCase());
  for (const match of text.matchAll(calendar)) {
    const [, before, month, after] = match;
    if (!before && !after) continue;
    const m = month!.slice(0, 3).toLowerCase(), d = Number(before ?? after);
    const date = `date:${m}:${d}`;
    values.push(date);
    // A fix on Saturday and a statement on Sunday, December 27 cannot
    // support "Saturday, December 27". Require a single matching phrase.
    const prefix = text.slice(Math.max(0, match.index - 23), match.index);
    const tail = text.slice(match.index + match[0].length, match.index + match[0].length + 28);
    const year = /^,?[ \t]+((?:18|19|20)\d{2})\b/u.exec(tail);
    const short = (priorWeekday.exec(prefix)?.[1] ?? followingWeekday.exec(tail.slice(year?.[0].length ?? 0))?.[1])?.slice(0, 3).toLowerCase();
    const day = short && days.find((name) => name.startsWith(short));
    if (day) {
      if (!values.includes("weekday:" + day)) values.push("weekday:" + day);
      values.push(`${date}:${day}`);
    }
    if (year) values.push(`${date}:${year[1]}`);
    const moment = new Date(Date.UTC(year ? Number(year[1]) : 2000, months.indexOf(m), d));
    if (moment.getUTCDate() !== d || (year && day && days[moment.getUTCDay()] !== day)) values.push("invalid-calendar-date");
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
function bound(estimate: string | undefined): string {
  return !estimate ? "exact" : /^(?:at least|no fewer than)$/iu.test(estimate) ? "minimum"
    : /^(?:over|above|more than)$/iu.test(estimate) ? "above"
    : /^(?:nearly|almost|just under)$/iu.test(estimate) ? "nearly"
    : /^(?:up to|as many as|at most|no more than|capped at|a maximum of|cap of)$/iu.test(estimate) ? "maximum"
    : /^(?:under|less than|fewer than)$/iu.test(estimate) ? "below" : "about";
}
function toll(harm: string, estimate: string | undefined, amount: string): string {
  const type = /injur|wound/iu.test(harm) ? "injured" : "dead";
  return `${type}:${bound(estimate)}:${figures(amount)[0]}`;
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

const normalizeMoney = (text: string) => text.toLowerCase().replace(/(\d),(?=\d{3}\b)/gu, "$1")
  .replace(/([$€£₹]\s*\d+(?:\.\d+)?)\s*(k|m|bn?)\b/gu, (_, value: string, suffix: string) =>
    value + " " + (suffix === "k" ? "thousand" : suffix === "m" ? "million" : "billion"));

/** The amount in an unverified post or a flagged transaction is not a
 * confirmed loss. Bind the qualification to the amount in the same clause.
 * A subsequent, independently sourced amount can still support an update. */
export function moneyClaims(text: string) {
  const claims = [];
  for (const clause of normalizeMoney(text).split(/[;\n]|[.!?]\s+|, (?:but|while|whereas|although)\s+/u)) {
    if (!/[$€£₹]|\b(?:dollars?|euros?|rupees?|pounds?|usd|eur|gbp|inr)\b/u.test(clause)) continue;
    for (const match of clause.matchAll(amount)) {
      const currency = unit(match[0]);
      if (!currency || currency === "points" || currency === "percent") continue;
      const before = clause.slice(Math.max(0, match.index - 118), match.index);
      const after = clause.slice(match.index + match[0].length, match.index + match[0].length + 65);
      const nearby = before + " " + after;
      const transaction = /\b(?:withdrawals?|outflows?|transfers?|transactions?|movements? of (?:funds|money))\b/u.test(nearby) &&
        /\b(?:flagged|suspicious|unusual|questionable|potentially fraudulent|unexplained|under review)\b/u.test(nearby);
      const unverified = /\b(?:unverified|unconfirmed|unsubstantiated|unproven|disputed|not verified|not confirmed)\b/u.test(nearby);
      const loss = /\b(?:stolen|stole|theft|lost|loss(?:es)?|drained|took|looted)\b/u.test(nearby);
      const limit = /\b(about|around|roughly|approximately|estimated(?: at)?|nearly|almost|up to|at least|more than|over|less than|at most|no more than|capped at|a maximum of|cap of) (?:a total of )?(?:us)?$/u.exec(before)?.[1];
      const precision = bound(limit ?? nearby.match(/\b(?:estimate[sd]?|projected|projection)\b/u)?.[0]);
      const confirmed = /\b(?:confirm(?:s|ed|ing)?|verif(?:y|ies|ied|ying)|admit(?:s|ted)?|official(?:ly)?|disclos(?:es?|ed))\b/u.test(nearby) && !unverified;
      claims.push({ key: `${figures(match[1]!)[0]}:${match[2] ?? ""}:${currency}`, transaction, unverified, precision, confirmed, loss });
    }
  }
  return claims;
}

export function unsupportedMoney(text: string, cited: ReturnType<typeof moneyClaims>): string[] {
  const errors: string[] = [];
  for (const claim of moneyClaims(text)) {
    const supported = cited.some((from) => {
      if (from.key !== claim.key) return false;
      if (from.transaction && (!claim.transaction || claim.loss && !from.loss)) return false;
      if (from.unverified && !claim.unverified || from.precision !== claim.precision) return false;
      return !claim.confirmed || from.confirmed;
    });
    if (!supported) errors.push(claim.key + " (check the estimate, transaction and who confirmed it)");
  }
  return errors;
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
  const normalized = normalizeMoney(text);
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
