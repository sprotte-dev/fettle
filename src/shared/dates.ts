const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const dayAndYear = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });
const full = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** The time for today, otherwise the day, with the year only when it is another one. */
export function shortDate(iso: string, now = new Date()) {
  const date = new Date(iso);
  return date.toDateString() === now.toDateString() ? time.format(date) : dayOf(date, now);
}

/** Like "09:30", in 24 hours. */
export const toTime = (date: Date) => time.format(date);

/** The same for a day like "2027-01-31", which has no time and no time zone. */
export const shortDay = (date: string, now = new Date()) => dayOf(toDate(date), now);

const dayOf = (date: Date, now: Date) =>
  (date.getFullYear() === now.getFullYear() ? day : dayAndYear).format(date);

export function fullDate(iso: string) {
  return full.format(new Date(iso));
}

const weekdayAndDay = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** Like "Sun 31 Jan 2027", for a day like "2027-01-31". */
export const longDay = (day: string) => weekdayAndDay.format(toDate(day)).replace(",", "");

/** Local time, because a day has no time zone. */
export const toDate = (day: string) => new Date(`${day}T00:00`);

export function toDay(date: Date) {
  const pad = (number: number, length = 2) => String(number).padStart(length, "0");
  // The calendar can extend beyond December 9999. ISO requires a sign and six digits there.
  const year = date.getFullYear();
  const yyyy = year > 9999 ? `+${pad(year, 6)}` : pad(year, 4);
  return `${yyyy}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Stays in the month when the new one is shorter. */
export function moveDay(day: string, { days = 0, months = 0 }) {
  const date = toDate(day);
  if (months !== 0) {
    const last = new Date(date);
    last.setMonth(date.getMonth() + months + 1, 0);
    date.setMonth(date.getMonth() + months, Math.min(date.getDate(), last.getDate()));
  }
  date.setDate(date.getDate() + days);
  return toDay(date);
}

const MONTHS =
  "january february march april may june july august september october november december";
const WEEKDAYS = "sunday monday tuesday wednesday thursday friday saturday";

/** The place of a name in the list. Three letters are enough. */
function indexOf(names: string, start: string) {
  const index = names.split(" ").findIndex((name) => name.startsWith(start));
  return start.length < 3 || index < 0 ? undefined : index;
}

/**
 * Understands days as people type them, such as "fri", "in 2 weeks", "31 jan" or "31.1.2027".
 * Without a year, it is the next such day. `null` means no date, `undefined` that it is unclear.
 */
export function parseDay(text: string, now = new Date()): string | null | undefined {
  const input = text
    .trim()
    .toLowerCase()
    .replace(/[\s,]+/g, " ");
  const today = toDay(now);
  if (/^(no|none|no date|no due date)$/.test(input)) return null;
  if (input.length > 2 && "today".startsWith(input)) return today;
  if (input.length > 2 && "tomorrow".startsWith(input)) return moveDay(today, { days: 1 });

  const weekday = input === "next week" ? 1 : indexOf(WEEKDAYS, input.replace(/^next /, ""));
  if (weekday !== undefined) {
    return moveDay(today, { days: ((weekday - now.getDay() + 6) % 7) + 1 });
  }
  const [, count, unit] = /^(?:in |\+)?(\d{1,3}) ?(d|days?|w|weeks?|m|months?)$/.exec(input) ?? [];
  if (unit?.startsWith("m")) return moveDay(today, { months: Number(count) });
  if (unit) return moveDay(today, { days: Number(count) * (unit.startsWith("w") ? 7 : 1) });

  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(input);
  if (iso) return find(now, Number(iso[3]), Number(iso[2]) - 1, iso[1]);
  const numbers = /^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{4}|\d{2})?)?$/.exec(input);
  if (numbers) return find(now, Number(numbers[1]), Number(numbers[2]) - 1, numbers[3]);
  const dayFirst = /^(\d{1,2})\.? ?([a-z]+)\.?(?: (\d{4}|\d{2}))?$/.exec(input);
  if (dayFirst) return find(now, Number(dayFirst[1]), indexOf(MONTHS, dayFirst[2]), dayFirst[3]);
  const monthFirst = /^([a-z]+)\.? (\d{1,2})(?: (\d{4}))?$/.exec(input);
  if (monthFirst) {
    return find(now, Number(monthFirst[2]), indexOf(MONTHS, monthFirst[1]), monthFirst[3]);
  }
}

function find(now: Date, day: number, month: number | undefined, year: string | undefined) {
  if (month === undefined) return undefined;
  const isReal = (date: Date) => date.getMonth() === month && date.getDate() === day;
  // The multi-argument Date constructor interprets years below 100 as 1900 to 1999.
  const date = new Date(now);
  if (year !== undefined) {
    if (year === "0000") return undefined;
    date.setFullYear(year.length === 2 ? 2000 + Number(year) : Number(year), month, day);
    return isReal(date) ? toDay(date) : undefined;
  }
  // 29 February can be far away.
  for (let year = now.getFullYear(); year <= Math.min(now.getFullYear() + 8, 9999); year++) {
    date.setFullYear(year, month, day);
    if (isReal(date) && toDay(date) >= toDay(now)) return toDay(date);
  }
}
