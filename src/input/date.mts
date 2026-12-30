/** Milliseconds in a day: every day is 24 hours long in UTC. */
const DAY_MS = 86_400_000

/** `YYYY-MM-DD` of a year from 1000 (PostgreSQL has no year 0, and no domain expires before 1000), in three groups. */
const CALENDAR_DATE = /^([1-9]\d{3})-(\d{2})-(\d{2})$/u

/**
 * The text if it is a real calendar date written `YYYY-MM-DD` (`2028-02-29`, not `2026-02-29` or `2026-13-01`), else `null`.
 * A date is kept as that text end to end (qpanel-common types a `date` column as `string`): it never becomes a `Date` that a
 * time zone could shift by a day. `Date` is only the calendar: `2026-02-30` rolls over to `2026-03-02`, which differs. The answer is
 * built from the three groups of the match, not from the text, so a text with anything around the date is refused by the anchors
 * and by nothing else.
 */
export function readCalendarDate(text: string): string | null {
  const match = CALENDAR_DATE.exec(text)

  if (match === null) return null

  const [, year, month, day] = match
  const date = `${year}-${month}-${day}`

  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).toISOString().slice(0, 10) === date ? date : null
}

/** The UTC date of an instant, `YYYY-MM-DD`. `now` is epoch milliseconds from the injected clock. */
export function utcDate(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/** The UTC date `days` days after the instant `now`. */
export function utcDateAfter(now: number, days: number): string {
  return utcDate(now + days * DAY_MS)
}

/**
 * The instant twelve calendar months before `now`, as ISO 8601 in UTC: the same month, day and time a year earlier. The year before
 * a 29 February has none, and the answer is its 28 February.
 */
export function utcYearBefore(now: number): string {
  const instant = new Date(now)
  const month = instant.getUTCMonth()

  instant.setUTCFullYear(instant.getUTCFullYear() - 1)
  // A 29 February has rolled over into March: day 0 of a month is the last day of the month before.
  if (instant.getUTCMonth() !== month) instant.setUTCDate(0)

  return instant.toISOString()
}

/** Whole days from the UTC date of `now` to `date` (negative once it has passed). Both are midnight UTC, so the result is whole. */
export function daysUntil(date: string, now: number): number {
  return (Date.parse(date) - Date.parse(utcDate(now))) / DAY_MS
}

/** The instant a UTC calendar date begins: midnight at the start of `date`, which must be a date `readCalendarDate` accepted. */
export function startOfUtcDate(date: string): Date {
  return new Date(Date.parse(date))
}

/** The instant the UTC calendar date after `date` begins, which is where `date` ends: the exclusive upper bound of a day. */
export function endOfUtcDate(date: string): Date {
  return new Date(Date.parse(date) + DAY_MS)
}

/** The day `months` calendar months after `date`: the same day of the month, or the last one of a month that has no such day. */
function addMonths(date: string, months: number): string {
  const start = new Date(Date.parse(date))
  // Day 0 of the month after the one wanted is the last day of the one wanted.
  const day = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months + 1, 0))

  day.setUTCDate(Math.min(start.getUTCDate(), day.getUTCDate()))

  return day.toISOString().slice(0, 10)
}

/**
 * The first day, `today` or later, that is a whole number of periods of `months`, at least one, after `bought`: the day of the
 * purchase is not a renewal. Each one is counted from `bought`, not from the one before: a monthly renewal of a 31 January falls
 * on 28 February and then on 31 March, and a yearly one of a 29 February comes back to the 29th in a leap year.
 */
export function nextRenewal(bought: string, months: number, today: string): string {
  const start = new Date(Date.parse(bought))
  const now = new Date(Date.parse(today))
  const between = (now.getUTCFullYear() - start.getUTCFullYear()) * 12 + now.getUTCMonth() - start.getUTCMonth()
  // The whole periods between the two months, one at least. The day may still put the last one before today.
  const periods = Math.max(1, Math.floor(between / months))
  const day = addMonths(bought, periods * months)

  return day >= today ? day : addMonths(bought, (periods + 1) * months)
}
