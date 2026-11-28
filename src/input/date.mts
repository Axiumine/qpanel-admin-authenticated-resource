/** Milliseconds in a day: every day is 24 hours long in UTC. */
const DAY_MS = 86_400_000

/** `YYYY-MM-DD` of a year from 1000 (PostgreSQL has no year 0, and no domain expires before 1000). */
const CALENDAR_DATE = /^[1-9]\d{3}-\d{2}-\d{2}$/u

/**
 * The text if it is a real calendar date written `YYYY-MM-DD` (`2028-02-29`, not `2026-02-29` or `2026-13-01`), else `null`.
 * A date is kept as that text end to end (qpanel-common types a `date` column as `string`): it never becomes a `Date` that a
 * time zone could shift by a day. `Date` is only the calendar: `2026-02-30` rolls over to `2026-03-02`, which differs.
 */
export function readCalendarDate(text: string): string | null {
  if (!CALENDAR_DATE.test(text)) return null

  const time = Date.parse(text)

  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === text ? text : null
}

/** The UTC date of an instant, `YYYY-MM-DD`. `now` is epoch milliseconds from the injected clock. */
export function utcDate(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/** The UTC date `days` days after the instant `now`. */
export function utcDateAfter(now: number, days: number): string {
  return utcDate(now + days * DAY_MS)
}

/** Whole days from the UTC date of `now` to `date` (negative once it has passed). Both are midnight UTC, so the result is whole. */
export function daysUntil(date: string, now: number): number {
  return (Date.parse(date) - Date.parse(utcDate(now))) / DAY_MS
}
