import { describe, expect, it } from 'vitest'

import {
  readSubdomainContents,
  readSubdomainCreate,
  readSubdomainFields,
  readSubdomainLabel,
  readSubdomainUpdate,
  SUBDOMAIN_LIST_MAX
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

  it('answers @, trimmed, for the domain itself', () => {
    expect(readSubdomainLabel(' @ ', DOMAIN)).toBe('@')
    expect(() => readSubdomainLabel('@.api', DOMAIN)).toThrow(BAD_USER_INPUT)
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

const ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const OTHER = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'

describe('readSubdomainContents', () => {
  const EMPTY = { services: [], idAppDatabaseUsers: [], newUsers: [] }

  it('answers three empty lists for an input with none, absent or null', () => {
    expect(readSubdomainContents({})).toEqual(EMPTY)
    expect(readSubdomainContents({ services: null, idAppDatabaseUsers: null, newDatabaseUsers: null })).toEqual(EMPTY)
  })

  it('validates each service as createService does', () => {
    expect(
      readSubdomainContents({ services: [{ name: ' web ', port: 443, idServer: ID, host: 'LOCALHOST' }, { name: 'db' }] })
        .services
    ).toEqual([{ name: 'web', port: 443, idServer: ID, host: 'localhost' }, { name: 'db' }])
    expect(() => readSubdomainContents({ services: [{ name: ' ' }] })).toThrow(BAD_USER_INPUT)
    expect(() => readSubdomainContents({ services: [{ name: 'web', host: '10.0.0.1' }] })).toThrow(BAD_USER_INPUT)
    expect(() => readSubdomainContents({ services: [{ name: 'web', priceCents: 1 }] })).toThrow(BAD_USER_INPUT)
  })

  it('takes each existing user once, whatever the case of its id', () => {
    expect(readSubdomainContents({ idAppDatabaseUsers: [ID, OTHER, ID.toUpperCase(), OTHER] }).idAppDatabaseUsers).toEqual([
      ID,
      OTHER
    ])
    expect(() => readSubdomainContents({ idAppDatabaseUsers: ['nope'] })).toThrow(BAD_USER_INPUT)
  })

  it('reads a new user in a database that exists or in a new one, with its credential', () => {
    expect(
      readSubdomainContents({
        newDatabaseUsers: [
          { idAppDatabase: ID, newDatabase: null, username: ' shop ', password: ' pw ' },
          { newDatabase: { idDbInstance: OTHER, name: ' shop ' }, username: 'api', roles: ['readWrite'] }
        ]
      }).newUsers
    ).toEqual([
      { target: { idAppDatabase: ID }, write: { values: { username: 'shop' }, password: ' pw ' } },
      {
        target: { newDatabase: { idDbInstance: OTHER, name: ' shop ' } },
        write: { values: { username: 'api', roles: ['readWrite'] }, password: undefined }
      }
    ])
  })

  it.each([
    ['both a database and a new one', { idAppDatabase: ID, newDatabase: { idDbInstance: ID, name: 'a' }, username: 'u' }],
    ['neither', { username: 'u' }],
    ['two nulls', { idAppDatabase: null, newDatabase: null, username: 'u' }],
    ['a database id that is not one', { idAppDatabase: 'nope', username: 'u' }],
    ['an instance id that is not one', { newDatabase: { idDbInstance: 'nope', name: 'a' }, username: 'u' }],
    ['a blank username', { idAppDatabase: ID, username: ' ' }],
    ['an empty password', { idAppDatabase: ID, username: 'u', password: '' }]
  ])('refuses a new user with %s', (_label, user) => {
    expect(() => readSubdomainContents({ newDatabaseUsers: [user] })).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['services', (n: number) => ({ services: Array.from({ length: n }, (_, i) => ({ name: `s${i}` })) })],
    ['idAppDatabaseUsers', (n: number) => ({ idAppDatabaseUsers: Array.from({ length: n }, () => ID) })],
    [
      'newDatabaseUsers',
      (n: number) => ({ newDatabaseUsers: Array.from({ length: n }, () => ({ idAppDatabase: ID, username: 'u' })) })
    ]
  ])('takes 50 entries of %s and refuses 51', (_label, input) => {
    expect(SUBDOMAIN_LIST_MAX).toBe(50)
    expect(() => readSubdomainContents(input(50))).not.toThrow()
    expect(() => readSubdomainContents(input(51))).toThrow(BAD_USER_INPUT)
  })
})
