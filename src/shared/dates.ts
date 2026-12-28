const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const dayAndYear = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" });
const full = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** The time for today, otherwise the day, with the year only when it is another one. */
export function shortDate(iso: string, now = new Date()) {
  const date = new Date(iso);
  return date.toDateString() === now.toDateString() ? time.format(date) : dayOf(date, now);
}

/** The same for a day like "2027-01-31", which has no time and no time zone. */
export const shortDay = (date: string, now = new Date()) => dayOf(new Date(`${date}T00:00`), now);

const dayOf = (date: Date, now: Date) =>
  (date.getFullYear() === now.getFullYear() ? day : dayAndYear).format(date);

export function fullDate(iso: string) {
  return full.format(new Date(iso));
}
