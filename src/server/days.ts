// Calendar days, in the time zone of the server, which the TZ setting changes.

/** The day of a moment, as in "2026-12-25". */
export function dayOf(time: number): string {
  const date = new Date(time);
  return [String(date.getFullYear()).padStart(4, "0"), ...[date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0"))].join("-");
}

const at = (day: string, later = 0): Date => {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(year, month - 1, date + later);
};

/** The moment that a day is over. */
export const endOf = (day: string): number => at(day, 1).getTime();

const long = new Intl.DateTimeFormat("en", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const brief = new Intl.DateTimeFormat("en", { month: "long", day: "numeric" });
export const dayName = (day: string): string => long.format(at(day));
export const shortDayName = (day: string): string => brief.format(at(day));
