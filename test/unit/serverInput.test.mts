import { describe, expect, it } from 'vitest'

import { readServerCreate, readServerName, readServerUpdate, SERVER_NAME_MAX } from '../../src/modules/server/input.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

describe('readServerName', () => {
  it('answers the trimmed name, 1 to 100 characters', () => {
    expect(SERVER_NAME_MAX).toBe(100)
    expect(readServerName('  web1 ')).toBe('web1')
    expect(readServerName('x'.repeat(100))).toHaveLength(100)
  })

  it.each([
    ['null', null],
    ['nothing', ''],
    ['blanks', '   '],
    ['101 characters', 'x'.repeat(101)],
    ['a NUL', 'a\u0000b']
  ])('refuses %s', (_label, raw) => {
    expect(() => readServerName(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readServerCreate and readServerUpdate', () => {
  it('create always has the name, and leaves out the notes it is not given', () => {
    expect(readServerCreate({ name: ' web1 ' })).toStrictEqual({ name: 'web1' })
    expect(readServerCreate({ name: 'web1', notes: ' rack 3 ' })).toStrictEqual({ name: 'web1', notes: 'rack 3' })
    expect(() => readServerCreate({ name: ' ' })).toThrow(BAD_USER_INPUT)
  })

  it('update writes only what the input names, and clears the notes with null or a blank text', () => {
    expect(readServerUpdate({})).toStrictEqual({})
    expect(readServerUpdate({ name: ' db1 ' })).toStrictEqual({ name: 'db1' })
    expect(readServerUpdate({ notes: null })).toStrictEqual({ notes: null })
    expect(readServerUpdate({ notes: '  ' })).toStrictEqual({ notes: null })
    expect(() => readServerUpdate({ name: null })).toThrow(BAD_USER_INPUT)
    expect(() => readServerUpdate({ notes: 'x'.repeat(10_001) })).toThrow(BAD_USER_INPUT)
  })
})
