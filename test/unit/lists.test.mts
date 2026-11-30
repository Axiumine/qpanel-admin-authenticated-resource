import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  orderBySort,
  readPaging,
  readSearchPattern,
  readSort,
  SEARCH_MAX,
  type SortArg,
  type SortExpressions
} from '../../src/lists/lists.mts'
import { createFakeDb } from '../support/fakeDb.mts'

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

type Field = 'NAME' | 'PLACE' | 'WHEN'

const asc = (field: Field): SortArg<Field> => ({ field, direction: 'ASC' })
const desc = (field: Field): SortArg<Field> => ({ field, direction: 'DESC' })

describe('readSort', () => {
  const defaults = [asc('NAME')]

  it.each([
    ['absent', undefined],
    ['null', null],
    ['empty', []]
  ])('is the default when the sort is %s', (_label, raw) => {
    expect(readSort<Field>(raw, defaults)).toBe(defaults)
    expect(readSort<Field>(raw, [])).toEqual([])
  })

  it.each([
    ['one key', [desc('PLACE')]],
    ['two keys', [desc('PLACE'), asc('NAME')]],
    ['every field', [asc('WHEN'), desc('PLACE'), asc('NAME')]]
  ])('is the keys the caller names, in their order: %s', (_label, raw) => {
    expect(readSort<Field>(raw, defaults)).toEqual(raw)
  })

  it.each([
    ['next to each other', [asc('NAME'), asc('NAME')]],
    ['in two directions', [asc('NAME'), desc('NAME')]],
    ['apart', [asc('PLACE'), asc('NAME'), desc('PLACE')]]
  ])('refuses a field named twice, %s', (_label, raw) => {
    expect(() => readSort<Field>(raw, defaults)).toThrow(BAD_USER_INPUT)
  })
})

describe('orderBySort', () => {
  const { db } = createFakeDb()
  const expressions: SortExpressions<Database, 'datacenter', Field> = {
    NAME: (eb) => eb.fn('lower', ['name']),
    PLACE: [(eb) => eb.ref('provider'), (eb) => eb.ref('region')],
    WHEN: (eb) => eb.ref('createdAt')
  }
  const clause = (keys: readonly SortArg<Field>[]) =>
    orderBySort(db.selectFrom('datacenter').selectAll(), keys, expressions, 'id').compile().sql

  const FROM = 'select * from "qpanel"."datacenter" order by '

  it('is the id alone, newest first, with no key', () => {
    expect(clause([])).toBe(`${FROM}"id" desc`)
  })

  it('puts a row with no value last in either direction, and breaks the ties by id in that direction', () => {
    expect(clause([asc('NAME')])).toBe(`${FROM}lower("name") asc nulls last, "id" asc`)
    expect(clause([desc('NAME')])).toBe(`${FROM}lower("name") desc nulls last, "id" desc`)
  })

  it('applies every expression of a field, one after the other, in the direction of its key', () => {
    expect(clause([asc('PLACE')])).toBe(`${FROM}"provider" asc nulls last, "region" asc nulls last, "id" asc`)
    expect(clause([desc('PLACE')])).toBe(`${FROM}"provider" desc nulls last, "region" desc nulls last, "id" desc`)
  })

  it('applies the keys in their order, and gives the id the direction of the last one', () => {
    expect(clause([asc('WHEN'), desc('NAME')])).toBe(
      `${FROM}"created_at" asc nulls last, lower("name") desc nulls last, "id" desc`
    )
    expect(clause([desc('NAME'), desc('PLACE'), asc('WHEN')])).toBe(
      `${FROM}lower("name") desc nulls last, "provider" desc nulls last, "region" desc nulls last, "created_at" asc nulls last, "id" asc`
    )
  })
})
