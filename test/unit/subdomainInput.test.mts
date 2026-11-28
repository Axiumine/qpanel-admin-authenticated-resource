import { describe, expect, it } from 'vitest'

import {
  readSubdomainCreate,
  readSubdomainFields,
  readSubdomainLabel,
  readSubdomainUpdate
} from '../../src/modules/subdomain/input.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

const DOMAIN = 'example.com'

describe('readSubdomainLabel', () => {
  it('answers the A-label form of what was typed, trimmed', () => {
    expect(readSubdomainLabel('  API.Staging ', DOMAIN)).toBe('api.staging')
    expect(readSubdomainLabel('müller', DOMAIN)).toBe('xn--mller-kva')
  })

  it.each([
    ['null', null],
    ['nothing', ''],
    ['blanks', '   '],
    ['an empty label', 'a..b'],
    ['an underscore', '_dmarc'],
    ['a NUL', 'a\u0000b'],
    ['a very long text', `${'a.'.repeat(300)}b`]
  ])('refuses %s', (_label, raw) => {
    expect(() => readSubdomainLabel(raw, DOMAIN)).toThrow(BAD_USER_INPUT)
  })

  it('checks the length of the whole FQDN against the domain it is for', () => {
    const domain = `${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.com`

    expect(readSubdomainLabel('a'.repeat(57), domain)).toHaveLength(57)
    expect(() => readSubdomainLabel('a'.repeat(58), domain)).toThrow(BAD_USER_INPUT)
  })
})

describe('readSubdomainFields', () => {
  it('writes only the columns the input names', () => {
    expect(readSubdomainFields({})).toStrictEqual({})
    expect(readSubdomainFields({ environment: 'staging' })).toStrictEqual({ environment: 'staging' })
    expect(readSubdomainFields({ notes: ' n ' })).toStrictEqual({ notes: 'n' })
  })

  it('clears the environment with null, and the notes with null or a blank text', () => {
    expect(readSubdomainFields({ environment: null })).toEqual({ environment: null })
    expect(readSubdomainFields({ notes: null })).toEqual({ notes: null })
    expect(readSubdomainFields({ notes: '  ' })).toEqual({ notes: null })
  })

  it('refuses notes over 10000 characters', () => {
    expect(() => readSubdomainFields({ notes: 'x'.repeat(10_001) })).toThrow(BAD_USER_INPUT)
  })
})

describe('readSubdomainCreate and readSubdomainUpdate', () => {
  it('create always has the label', () => {
    expect(readSubdomainCreate({ label: 'Staging' }, DOMAIN)).toEqual({ label: 'staging' })
    expect(readSubdomainCreate({ label: 'api', environment: 'production', notes: 'n' }, DOMAIN)).toEqual({
      label: 'api',
      environment: 'production',
      notes: 'n'
    })
    expect(() => readSubdomainCreate({ label: ' ' }, DOMAIN)).toThrow(BAD_USER_INPUT)
  })

  it('update has the label only when the input names it', () => {
    expect(readSubdomainUpdate({}, DOMAIN)).toEqual({})
    expect(readSubdomainUpdate({ label: 'Web', environment: null }, DOMAIN)).toEqual({ label: 'web', environment: null })
    expect(() => readSubdomainUpdate({ label: null }, DOMAIN)).toThrow(BAD_USER_INPUT)
    expect(() => readSubdomainUpdate({ label: '' }, DOMAIN)).toThrow(BAD_USER_INPUT)
  })
})
