import { describe, expect, it } from 'vitest'

import { AppError } from '../../src/errors/appError.mts'
import { orNotFound, readId, readReferenceId } from '../../src/input/id.mts'
import { ifGiven, NOTES_MAX, orInvalid, readNotes, readOptionalText, readRequiredText } from '../../src/input/text.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown
const NOT_FOUND = expect.objectContaining({ code: 'NOT_FOUND' }) as unknown

describe('readOptionalText', () => {
  it.each([
    ['plain text', 'Acme', 'Acme'],
    ['leading and trailing blanks', '  \t Acme Srl \n', 'Acme Srl'],
    ['blanks inside', 'Acme   Srl', 'Acme   Srl'],
    ['a line break inside', 'one\ntwo', 'one\ntwo'],
    ['a no-break space around', ' Acme ', 'Acme']
  ])('answers the trimmed text of %s', (_label, raw, expected) => {
    expect(readOptionalText(raw, 100)).toBe(expected)
  })

  it.each([
    ['an empty string', ''],
    ['blanks only', ' \t\n '],
    ['a no-break space only', ' ']
  ])('answers null for %s', (_label, raw) => {
    expect(readOptionalText(raw, 100)).toBeNull()
  })

  it('accepts exactly `max` characters after trimming, and refuses one more', () => {
    expect(readOptionalText(` ${'x'.repeat(5)} `, 5)).toBe('xxxxx')
    expect(() => readOptionalText('x'.repeat(6), 5)).toThrow(BAD_USER_INPUT)
    expect(() => readOptionalText(` ${'x'.repeat(6)} `, 5)).toThrow(BAD_USER_INPUT)
  })

  it('counts UTF-16 code units, as the SPA does', () => {
    expect(readOptionalText('😀😀', 4)).toBe('😀😀')
    expect(() => readOptionalText('😀😀', 3)).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['a NUL alone', '\u0000'],
    ['a NUL inside short text', 'a\u0000b'],
    ['a NUL at the end', 'abc\u0000']
  ])('refuses %s: PostgreSQL would', (_label, raw) => {
    expect(() => readOptionalText(raw, 100)).toThrow(BAD_USER_INPUT)
  })

  it('throws an AppError that carries a code and nothing else', () => {
    expect(() => readOptionalText('x'.repeat(6), 5)).toThrow(AppError)
  })
})

describe('readRequiredText', () => {
  it('answers the trimmed text', () => {
    expect(readRequiredText('  Acme ', 10)).toBe('Acme')
  })

  it.each([[''], ['   '], ['\n']])('refuses a blank text (%j)', (raw) => {
    expect(() => readRequiredText(raw, 10)).toThrow(BAD_USER_INPUT)
  })

  it('refuses a text over `max`', () => {
    expect(readRequiredText('xxxxx', 5)).toBe('xxxxx')
    expect(() => readRequiredText('xxxxxx', 5)).toThrow(BAD_USER_INPUT)
  })
})

describe('orInvalid', () => {
  it('answers a value, even an empty or false one', () => {
    expect(orInvalid('x')).toBe('x')
    expect(orInvalid('')).toBe('')
    expect(orInvalid(0)).toBe(0)
    expect(orInvalid(false)).toBe(false)
  })

  it('throws BAD_USER_INPUT for null', () => {
    expect(() => orInvalid(null)).toThrow(BAD_USER_INPUT)
  })
})

describe('readId', () => {
  it.each([
    ['0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'],
    ['0190AAAA-BBBB-7CCC-8DDD-EEEEFFFF0000'],
    ['01234567-89ab-cdef-0123-456789abcdef'],
    ['ffffffff-ffff-ffff-ffff-ffffffffffff'],
    ['00000000-0000-0000-0000-000000000000']
  ])('answers %s as it is', (id) => {
    expect(readId(id)).toBe(id)
  })

  it.each([
    ['nothing', ''],
    ['text', 'not-an-id'],
    ['no hyphens', '0190aaaabbbb7ccc8dddeeeeffff0000'],
    ['braces', '{0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000}'],
    ['a prefix', 'x0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'],
    ['a suffix', '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000x'],
    ['a line break after it', '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000\n'],
    ['a line break before it', '\n0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'],
    ['a non-hex letter', '0190aaaa-bbbb-7ccc-8ddd-eeeeffff000g'],
    ['a non-hex letter first', 'g190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'],
    ['a short first group', '190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'],
    ['a long first group', '00190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'],
    ['a short second group', '0190aaaa-bbb-7ccc-8ddd-eeeeffff0000'],
    ['a long second group', '0190aaaa-bbbbb-7ccc-8ddd-eeeeffff0000'],
    ['a short third group', '0190aaaa-bbbb-7cc-8ddd-eeeeffff0000'],
    ['a long third group', '0190aaaa-bbbb-7cccc-8ddd-eeeeffff0000'],
    ['a short fourth group', '0190aaaa-bbbb-7ccc-8dd-eeeeffff0000'],
    ['a long fourth group', '0190aaaa-bbbb-7ccc-8dddd-eeeeffff0000'],
    ['a short last group', '0190aaaa-bbbb-7ccc-8ddd-eeeeffff000'],
    ['a long last group', '0190aaaa-bbbb-7ccc-8ddd-eeeeffff00000'],
    ['an underscore for a hyphen', '0190aaaa_bbbb-7ccc-8ddd-eeeeffff0000']
  ])('answers NOT_FOUND for %s: it names no row', (_label, id) => {
    expect(() => readId(id)).toThrow(NOT_FOUND)
  })
})

describe('orNotFound', () => {
  it('answers a row, even a falsy one', () => {
    expect(orNotFound({ id: 1 })).toEqual({ id: 1 })
    expect(orNotFound(0)).toBe(0)
    expect(orNotFound(null)).toBeNull()
  })

  it('throws NOT_FOUND for undefined', () => {
    expect(() => orNotFound(undefined)).toThrow(NOT_FOUND)
  })
})

describe('readReferenceId', () => {
  it('answers a UUID as it is, in either case', () => {
    expect(readReferenceId('0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000')).toBe('0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000')
    expect(readReferenceId('0190AAAA-BBBB-7CCC-8DDD-EEEEFFFF0000')).toBe('0190AAAA-BBBB-7CCC-8DDD-EEEEFFFF0000')
  })

  it.each([
    ['nothing', ''],
    ['text', 'not-an-id'],
    ['a prefix', 'x0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'],
    ['a suffix', '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000x'],
    ['no hyphens', '0190aaaabbbb7ccc8dddeeeeffff0000']
  ])('answers BAD_USER_INPUT for %s: the mistake is in the input, not in a lookup', (_label, id) => {
    expect(() => readReferenceId(id)).toThrow(BAD_USER_INPUT)
  })
})

describe('ifGiven', () => {
  it('reads a value that was given, a falsy one included', () => {
    expect(ifGiven(3, (value) => value + 1)).toBe(4)
    expect(ifGiven(0, (value) => value + 1)).toBe(1)
    expect(ifGiven('', (value) => `${value}!`)).toBe('!')
  })

  it('answers undefined for null and undefined, without reading', () => {
    const read = (): never => {
      throw new Error('read')
    }

    expect(ifGiven(null, read)).toBeUndefined()
    expect(ifGiven(undefined, read)).toBeUndefined()
  })
})

describe('readNotes', () => {
  it('answers the trimmed text, null for null and for a blank text', () => {
    expect(readNotes('  renew in October ')).toBe('renew in October')
    expect(readNotes(null)).toBeNull()
    expect(readNotes('   ')).toBeNull()
    expect(readNotes('')).toBeNull()
  })

  it('accepts exactly 10000 characters, refuses one more and refuses a NUL', () => {
    expect(NOTES_MAX).toBe(10_000)
    expect(readNotes('x'.repeat(10_000))).toHaveLength(10_000)
    expect(() => readNotes('x'.repeat(10_001))).toThrow(BAD_USER_INPUT)
    expect(() => readNotes('a\u0000b')).toThrow(BAD_USER_INPUT)
  })
})
