import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  daysUntil,
  endOfUtcDate,
  readCalendarDate,
  startOfUtcDate,
  utcDate,
  utcDateAfter,
  utcYearBefore
} from '../../src/input/date.mts'

/** The days of a month (1 to 12) of the Gregorian calendar, written out so that the test does not lean on `Date`. */
function daysIn(year: number, month: number): number {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0

  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0
}

const two = (value: number): string => String(value).padStart(2, '0')

/** An instant well inside the years of four digits, so that a few years either way still have four. */
const instant = fc
  .date({ min: new Date('1100-01-01T00:00:00.000Z'), max: new Date('9900-12-31T23:59:59.999Z'), noInvalidDate: true })
  .map((date) => date.getTime())

describe('readCalendarDate', () => {
  it('answers null or the very text it was given, whatever the text', async () => {
    const dateish = fc.stringMatching(/^\s?\d{3,5}-\d{1,3}-\d{1,3}[\sTZ]?$/u)

    await fc.assert(
      fc.property(fc.oneof(fc.string({ unit: 'binary', maxLength: 20 }), dateish), (text) => {
        expect([null, text]).toContain(readCalendarDate(text))
      }),
      { numRuns: 500 }
    )
  })

  it('accepts a date written YYYY-MM-DD exactly when the calendar has that day', async () => {
    const year = fc.integer({ min: 1000, max: 9999 })
    const month = fc.oneof(fc.integer({ min: 0, max: 13 }), fc.integer({ min: 0, max: 99 }))
    const day = fc.oneof(fc.integer({ min: 0, max: 32 }), fc.integer({ min: 27, max: 32 }), fc.integer({ min: 0, max: 99 }))

    await fc.assert(
      fc.property(year, month, day, (y, m, d) => {
        const text = `${y}-${two(m)}-${two(d)}`
        const real = m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m)

        expect(readCalendarDate(text)).toBe(real ? text : null)
      }),
      { numRuns: 500 }
    )
  })
})

describe('the days of an instant', () => {
  it('puts every instant inside the 24 hours of its own UTC date', async () => {
    await fc.assert(
      fc.property(instant, (now) => {
        const date = utcDate(now)
        const start = startOfUtcDate(date).getTime()
        const end = endOfUtcDate(date).getTime()

        expect(readCalendarDate(date)).toBe(date)
        expect(end - start).toBe(86_400_000)
        expect(now).toBeGreaterThanOrEqual(start)
        expect(now).toBeLessThan(end)
        expect(utcDate(end - 1)).toBe(date)
        expect(utcDate(end)).not.toBe(date)
      })
    )
  })

  it('counts back the days it added', async () => {
    await fc.assert(
      fc.property(instant, fc.integer({ min: -3650, max: 3650 }), (now, days) => {
        const date = utcDateAfter(now, days)

        expect(readCalendarDate(date)).toBe(date)
        expect(daysUntil(date, now)).toBe(days)
      })
    )
  })

  it('goes back one calendar year, to the same month, day and time, or to 28 February from a 29th', async () => {
    const leapDay = fc
      .tuple(fc.integer({ min: 300, max: 2400 }), fc.integer({ min: 0, max: 86_399_999 }))
      .map(([four, time]) => Date.UTC(four * 4, 1, 29) + time)
      .filter((now) => new Date(now).getUTCDate() === 29)

    await fc.assert(
      fc.property(fc.oneof(instant, leapDay), (now) => {
        const from = new Date(now)
        const year = from.getUTCFullYear() - 1
        const month = from.getUTCMonth()
        const day = Math.min(from.getUTCDate(), daysIn(year, month + 1))

        expect(utcYearBefore(now)).toBe(`${year}-${two(month + 1)}-${two(day)}${from.toISOString().slice(10)}`)
      })
    )
  })
})
