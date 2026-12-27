/** Compare explicit weekdays for the same named journey, across reports.
 * Keep a planned arrival distinct from a departure or an onward trip. */
interface Dispute {
  subject: string;
  action: "arrival" | "departure" | "visit";
  place: string;
  days: Record<string, number[]>;
}

const event = /\b(arriv(?:al|e[sd]?|ing) (?:at|in)|land(?:s|ed|ing)? (?:at|in)|reach(?:es|ed|ing)?|expected in|depart(?:s|ed|ing)? from|leav(?:e[sd]?|ing)|left|visit(?:s|ed|ing)?|visit to) ([\p{L}’'-]+(?: [\p{L}’'-]+){0,2}?) (?:on )?(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/giu;
const actor = /(?:^|[^\p{L}])(\p{Lu}[\p{L}’'-]{2,})(?: (?:is|was|will|would|may|might|could|has|been|set|due|slated|scheduled|reportedly|expected|planning|to|plans|intends)){0,6} $/u;
const normal = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}]+/gu, " ").trim();
const actions = {
  arrival: /\b(?:arriv\w*|reach(?:es|ed|ing)?|land(?:s|ed|ing)?|expected in)\b/iu,
  departure: /\b(?:depart\w*|leav\w*|left)\b/iu,
  visit: /\bvisit\w*\b/iu,
};

function journeys(reports: string[]): Dispute[] {
  const events = new Map<string, Dispute>();
  for (const [i, text] of reports.entries()) {
    for (const match of text.matchAll(event)) {
      const [, verb, place, day] = match;
      const subject = actor.exec(text.slice(Math.max(0, match.index - 95), match.index))?.[1]?.replace(/[’']s$/u, "");
      if (!subject || /^(?:The|She|They|Police|Officials|President|Minister|Government)$/u.test(subject) ||
          !place!.split(" ").every((name) => /^\p{Lu}/u.test(name))) continue;
      const action = actions.arrival.test(verb!) ? "arrival" : actions.departure.test(verb!) ? "departure" : "visit";
      const key = normal([subject, action, place].join(" "));
      let item = events.get(key);
      if (!item) {
        item = { subject, action, place: place!, days: {} };
        events.set(key, item);
      }
      const sources = item.days[day!.toLowerCase()] ??= [];
      if (!sources.includes(i + 1)) sources.push(i + 1);
    }
  }
  return [...events.values()];
}

export function disputedTiming(reports: string[]): Dispute[] {
  return journeys(reports).filter(({ days }) => Object.keys(days).length >= 2 && new Set(Object.values(days).flat()).size >= 2);
}

/** Do not select a winner by the number of outlets. A body paragraph
 * giving a disputed day must explain it with evidence for each account.
 * Short display text must stand alone without a contested weekday. */
export function disputedDays(text: string, disputes: Dispute[], sources: number[] = []): string[] {
  if (!disputes.length) return [];
  const words = " " + normal(text) + " ";
  const direct = journeys([text]);
  const rejected = new Set<string>();
  for (const { subject, action, place, days } of disputes) {
    if (!actions[action].test(text)) continue;
    if (!words.includes(" " + normal(place) + " ") && !words.includes(" " + normal(subject) + " ")) continue;
    if (direct.some((entry) => entry.action === action) && !direct.some((entry) => entry.action === action &&
      normal(entry.place) === normal(place) && normal(entry.subject) === normal(subject))) continue;
    const mentioned = Object.keys(days).filter((day) => words.includes(" " + day + " "));
    if (!mentioned.length) continue;
    const support = mentioned.map((day) => days[day]!.filter((n) => sources.includes(n)));
    const accounted = mentioned.length === Object.keys(days).length && new Set(support.flat()).size >= 2 &&
      support.every((reports) => reports.length > 0) &&
      /\b(?:according to|reported|said|gave|differ\w*|while|earlier|later|initially|disagree\w*|instead|revised|updated)\b/iu.test(text);
    if (!accounted) for (const day of mentioned) rejected.add("weekday:" + day);
  }
  return [...rejected];
}
