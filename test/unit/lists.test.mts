import { describe, expect, it } from 'vitest'

import { DEFAULT_LIMIT, MAX_LIMIT, readPaging, readSearchPattern, SEARCH_MAX } from '../../src/lists/lists.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

describe('readPaging', () => {
  it('is 25 from the start when nothing is asked, whether the arguments are absent or null', () => {
    expect(DEFAULT_LIMIT).toBe(25)
    expect(readPaging({})).toEqual({ limit: 25, offset: 0 })
    expect(readPaging({ limit: null, offset: null })).toEqual({ limit: 25, offset: 0 })
  })

  it('is the default a list names when the limit is absent or null, and never when one is given', () => {
    expect(readPaging({}, 50)).toEqual({ limit: 50, offset: 0 })
    expect(readPaging({ limit: null, offset: 3 }, 50)).toEqual({ limit: 50, offset: 3 })
    expect(readPaging({ limit: 10 }, 50)).toEqual({ limit: 10, offset: 0 })
    expect(() => readPaging({ limit: 101 }, 50)).toThrow(BAD_USER_INPUT)
  })

  it.each([
    [{ limit: 1, offset: 0 }],
    [{ limit: 30, offset: 7 }],
    [{ limit: 100, offset: 0 }],
    [{ limit: 25, offset: 2_000_000_000 }]
  ])('answers what is asked: %j', (args) => {
    expect(readPaging(args)).toEqual(args)
  })

  it('answers the default of the one that is absent', () => {
    expect(readPaging({ limit: 10 })).toEqual({ limit: 10, offset: 0 })
    expect(readPaging({ offset: 50 })).toEqual({ limit: 25, offset: 50 })
  })

  it.each([
    ['a limit of 0', { limit: 0 }],
    ['a negative limit', { limit: -1 }],
    ['a limit of 101', { limit: 101 }],
    ['a huge limit', { limit: 2_000_000_000 }],
    ['a negative offset', { offset: -1 }],
    ['a good limit and a negative offset', { limit: 10, offset: -5 }],
    ['a bad limit and a good offset', { limit: 0, offset: 5 }]
  ])('refuses %s', (_label, args) => {
    expect(MAX_LIMIT).toBe(100)
    expect(() => readPaging(args)).toThrow(BAD_USER_INPUT)
  })
})

describe('readSearchPattern', () => {
  it.each([[undefined], [null], [''], ['   '], ['\n\t']])('is no search for %j', (raw) => {
    expect(readSearchPattern(raw)).toBeUndefined()
  })

  it('matches the trimmed text anywhere', () => {
    expect(readSearchPattern('acme')).toBe('%acme%')
    expect(readSearchPattern('  Acme Srl  ')).toBe('%Acme Srl%')
  })

  it.each([
    ['a percent sign', '100%', '%100\\%%'],
    ['an underscore', 'a_b', '%a\\_b%'],
    ['a backslash', 'a\\b', '%a\\\\b%'],
    ['every kind, every time', '%_\\%_\\', '%\\%\\_\\\\\\%\\_\\\\%'],
    ['no wildcard at all', 'plain text 123', '%plain text 123%']
  ])('escapes %s, so that it matches itself', (_label, raw, pattern) => {
    expect(readSearchPattern(raw)).toBe(pattern)
  })

  it('refuses a text over 200 characters, and takes exactly 200', () => {
    expect(SEARCH_MAX).toBe(200)
    expect(readSearchPattern('x'.repeat(200))).toBe(`%${'x'.repeat(200)}%`)
    expect(() => readSearchPattern('x'.repeat(201))).toThrow(BAD_USER_INPUT)
  })

  it('refuses a NUL', () => {
    expect(() => readSearchPattern('a\u0000b')).toThrow(BAD_USER_INPUT)
  })
})
