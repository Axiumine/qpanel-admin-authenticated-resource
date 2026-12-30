import { describe, expect, it } from 'vitest'

import {
  daysUntil,
  endOfUtcDate,
  nextRenewal,
  readCalendarDate,
  startOfUtcDate,
  utcDate,
  utcDateAfter,
  utcYearBefore
} from '../../src/input/date.mts'

describe('readCalendarDate', () => {
  it.each([
    ['an ordinary date', '2026-11-28'],
    ['the first of the year', '2026-01-01'],
    ['the last of the year', '2026-12-31'],
    ['the 29th of February of a leap year', '2028-02-29'],
    ['the 31st of a long month', '2026-07-31'],
    ['the 30th of a short month', '2026-04-30'],
    ['the 28th of February', '2026-02-28'],
    ['the first year allowed', '1000-01-01'],
    ['the last year', '9999-12-31']
  ])('accepts %s', (_label, text) => {
    expect(readCalendarDate(text)).toBe(text)
  })

  it.each([
    ['the 29th of February of a common year', '2026-02-29'],
    ['the 30th of February', '2026-02-30'],
    ['the 31st of a short month', '2026-04-31'],
    ['month 13', '2026-13-01'],
    ['month 00', '2026-00-10'],
    ['day 00', '2026-01-00'],
    ['day 32', '2026-01-32'],
    ['one digit for the month', '2026-1-05'],
    ['one digit for the day', '2026-01-5'],
    ['a year of three digits', '999-01-01'],
    ['a year of five digits', '20266-01-01'],
    ['year 0999, before the first allowed', '0999-01-01'],
    ['year 0000, which PostgreSQL has not', '0000-01-01'],
    ['a signed year', '+012026-01-01'],
    ['a time after the date', '2026-01-01T00:00:00Z'],
    ['a blank after the date', '2026-01-01 '],
    ['a blank before the date', ' 2026-01-01'],
    ['a line break after the date', '2026-01-01\n'],
    ['a line break before the date', '\n2026-01-01'],
    ['letters after a valid date', '2026-01-01x'],
    ['letters before a valid date', 'x2026-01-01'],
    ['a second date after a valid date', '2026-01-01 2026-01-02'],
    ['digits after a valid date', '2026-01-011'],
    ['slashes', '2026/01/01'],
    ['the day first', '28-11-2026'],
    ['words', 'tomorrow'],
    ['nothing', '']
  ])('refuses %s', (_label, text) => {
    expect(readCalendarDate(text)).toBeNull()
  })
})

describe('utcDate and utcDateAfter', () => {
  it('is the UTC date of the instant, whatever the time of day', () => {
    expect(utcDate(Date.UTC(2026, 10, 27, 0, 0, 0))).toBe('2026-11-27')
    expect(utcDate(Date.UTC(2026, 10, 27, 12, 0, 0))).toBe('2026-11-27')
    expect(utcDate(Date.UTC(2026, 10, 27, 23, 59, 59, 999))).toBe('2026-11-27')
    expect(utcDate(Date.UTC(2026, 10, 28, 0, 0, 0))).toBe('2026-11-28')
  })

  it('adds whole days across a month, a year and a leap day', () => {
    const noon = Date.UTC(2026, 10, 27, 12, 0, 0)

    expect(utcDateAfter(noon, 0)).toBe('2026-11-27')
    expect(utcDateAfter(noon, 1)).toBe('2026-11-28')
    expect(utcDateAfter(noon, 4)).toBe('2026-12-01')
    expect(utcDateAfter(noon, 35)).toBe('2027-01-01')
    expect(utcDateAfter(noon, 3650)).toBe('2036-11-24')
    expect(utcDateAfter(Date.UTC(2028, 1, 28, 23, 0, 0), 1)).toBe('2028-02-29')
  })
})

describe('daysUntil', () => {
  const now = Date.UTC(2026, 10, 27, 12, 0, 0)

  it.each([
    ['today', '2026-11-27', 0],
    ['tomorrow', '2026-11-28', 1],
    ['yesterday', '2026-11-26', -1],
    ['thirty days ahead, into the next month', '2026-12-27', 30],
    ['a year ahead', '2027-11-27', 365],
    ['a leap year ahead', '2028-11-27', 731],
    ['a year ago', '2025-11-27', -365]
  ])('counts %s', (_label, date, days) => {
    expect(daysUntil(date, now)).toBe(days)
  })

  it('counts from the UTC date, not from the hour', () => {
    expect(daysUntil('2026-11-28', Date.UTC(2026, 10, 27, 0, 0, 0))).toBe(1)
    expect(daysUntil('2026-11-28', Date.UTC(2026, 10, 27, 23, 59, 59))).toBe(1)
    expect(daysUntil('2026-11-28', Date.UTC(2026, 10, 28, 0, 0, 0))).toBe(0)
  })
})

describe('startOfUtcDate and endOfUtcDate', () => {
  it('starts a day at midnight UTC and ends it where the next one starts, whatever the time zone of the process', () => {
    expect(startOfUtcDate('2026-11-28')).toStrictEqual(new Date('2026-11-28T00:00:00.000Z'))
    expect(endOfUtcDate('2026-11-28')).toStrictEqual(new Date('2026-11-29T00:00:00.000Z'))
  })

  it('crosses the end of a month, of a year and of February', () => {
    expect(endOfUtcDate('2026-11-30')).toStrictEqual(new Date('2026-12-01T00:00:00.000Z'))
    expect(endOfUtcDate('2026-12-31')).toStrictEqual(new Date('2027-01-01T00:00:00.000Z'))
    expect(endOfUtcDate('2028-02-28')).toStrictEqual(new Date('2028-02-29T00:00:00.000Z'))
    expect(endOfUtcDate('2026-02-28')).toStrictEqual(new Date('2026-03-01T00:00:00.000Z'))
  })

  it('is a whole day from one to the other', () => {
    expect(endOfUtcDate('2026-03-29').getTime() - startOfUtcDate('2026-03-29').getTime()).toBe(86_400_000)
  })
})

describe('utcYearBefore', () => {
  it.each([
    ['an ordinary instant, to the millisecond', '2026-11-28T10:11:12.345Z', '2025-11-28T10:11:12.345Z'],
    ['the first instant of a year', '2026-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z'],
    ['the last instant of a month', '2026-03-31T23:59:59.999Z', '2025-03-31T23:59:59.999Z'],
    ['a 29 February, which the year before has not: its 28 February', '2028-02-29T06:00:00.000Z', '2027-02-28T06:00:00.000Z'],
    ['a 28 February after a leap year: the 28th, not the 29th', '2029-02-28T06:00:00.000Z', '2028-02-28T06:00:00.000Z'],
    ['a 1 March, a year after a leap year', '2029-03-01T00:00:00.000Z', '2028-03-01T00:00:00.000Z'],
    ['a 1 March, a leap year itself', '2028-03-01T00:00:00.000Z', '2027-03-01T00:00:00.000Z'],
    ['an instant of the year 1000', '1000-03-01T12:00:00.000Z', '0999-03-01T12:00:00.000Z']
  ])('goes back twelve calendar months from %s', (_label, now, expected) => {
    expect(utcYearBefore(Date.parse(now))).toBe(expected)
  })
})

describe('nextRenewal', () => {
  it.each([
    ['one period after a purchase still to come', '2027-03-15', 1, '2026-12-26', '2027-04-15'],
    ['a purchase a year and more to come, with no step back', '2029-01-05', 12, '2026-12-26', '2030-01-05'],
    ['a month after a purchase made today', '2026-12-26', 1, '2026-12-26', '2027-01-26'],
    ['today, when it is the day of a renewal', '2026-11-26', 1, '2026-12-26', '2026-12-26'],
    ['a monthly renewal later in the month', '2026-01-28', 1, '2026-12-26', '2026-12-28'],
    ['a monthly renewal already past this month, over the year', '2026-01-05', 1, '2026-12-26', '2027-01-05'],
    ['a monthly 31st in February: its last day', '2026-01-31', 1, '2026-02-01', '2026-02-28'],
    ['a monthly 31st after February: the 31st again', '2026-01-31', 1, '2026-03-01', '2026-03-31'],
    ['a monthly 31st on the last day of a shorter month', '2026-01-31', 1, '2026-04-30', '2026-04-30'],
    ['an annual renewal still to come this year', '2024-12-30', 12, '2026-12-26', '2026-12-30'],
    ['an annual renewal already past this year', '2024-03-10', 12, '2026-12-26', '2027-03-10'],
    ['an annual 29 February in a year with none', '2028-02-29', 12, '2029-01-01', '2029-02-28'],
    ['an annual 29 February in the next leap year', '2028-02-29', 12, '2032-01-01', '2032-02-29'],
    ['a quarter of the way through a period of two years', '2026-06-01', 24, '2026-12-26', '2028-06-01'],
    ['a period of four months counted from the first day', '2026-01-31', 4, '2026-06-01', '2026-09-30']
  ])('answers %s', (_label, first, months, today, expected) => {
    expect(nextRenewal(first, months, today)).toBe(expected)
  })
})
