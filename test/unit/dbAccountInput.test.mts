import { MAX_SECRET_PLAINTEXT_BYTES } from '@thedoctorweb_agency/qpanel-common/encryption/secretCipher'
import { describe, expect, it } from 'vitest'

import {
  applyEngineRules,
  DB_ACCOUNT_AUTH_DATABASE_MAX,
  DB_ACCOUNT_HOST_PATTERN_MAX,
  DB_ACCOUNT_ROLE_MAX,
  DB_ACCOUNT_ROLES_MAX,
  DB_ACCOUNT_USERNAME_MAX,
  DEFAULT_HOST_PATTERN,
  readDbAccountCreate,
  readDbAccountUpdate,
  readRoles,
  readUsername
} from '../../src/modules/dbAccount/input.mts'
import { toDbAccount } from '../../src/modules/dbAccount/model.mts'
import { readPassword } from '../../src/modules/secret/plaintext.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

const INSTANCE = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const FAKE = 'an-obviously-made-up-password'

describe('the limits', () => {
  it('are the ones the README and the SDL state', () => {
    expect({
      username: DB_ACCOUNT_USERNAME_MAX,
      authDatabase: DB_ACCOUNT_AUTH_DATABASE_MAX,
      hostPattern: DB_ACCOUNT_HOST_PATTERN_MAX,
      role: DB_ACCOUNT_ROLE_MAX,
      roles: DB_ACCOUNT_ROLES_MAX,
      hostDefault: DEFAULT_HOST_PATTERN
    }).toStrictEqual({ username: 128, authDatabase: 64, hostPattern: 255, role: 500, roles: 100, hostDefault: '%' })
  })
})

describe('readPassword', () => {
  it('keeps the text exactly as typed: spaces at either end are part of a password', () => {
    expect(readPassword('  a b  ')).toBe('  a b  ')
  })

  it('refuses an empty password', () => {
    expect(() => readPassword('')).toThrow(BAD_USER_INPUT)
  })

  it('accepts a blank one that is not empty', () => {
    expect(readPassword(' ')).toBe(' ')
  })

  it('accepts the largest the cipher takes and refuses one byte more', () => {
    expect(readPassword('a'.repeat(MAX_SECRET_PLAINTEXT_BYTES))).toHaveLength(MAX_SECRET_PLAINTEXT_BYTES)
    expect(() => readPassword('a'.repeat(MAX_SECRET_PLAINTEXT_BYTES + 1))).toThrow(BAD_USER_INPUT)
  })

  it('counts bytes, not characters', () => {
    // two bytes each: exactly the limit in bytes, half of it in characters
    expect(readPassword('é'.repeat(MAX_SECRET_PLAINTEXT_BYTES / 2))).toHaveLength(MAX_SECRET_PLAINTEXT_BYTES / 2)
    expect(() => readPassword('é'.repeat(MAX_SECRET_PLAINTEXT_BYTES / 2 + 1))).toThrow(BAD_USER_INPUT)
  })

  it('refuses a lone surrogate, which would come back as another text, and accepts a pair', () => {
    expect(() => readPassword('a\uD800b')).toThrow(BAD_USER_INPUT)
    expect(readPassword('a\u{1F511}b')).toBe('a\u{1F511}b')
  })

  it('does not put the text in the error', () => {
    expect.assertions(2)

    try {
      readPassword('')
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain(FAKE)
      expect((error as Error).message).not.toContain(FAKE)
    }
  })
})

describe('readUsername', () => {
  it('trims', () => {
    expect(readUsername('  root ')).toBe('root')
  })

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['null', null]
  ] as const)('refuses an %s one', (_label, raw) => {
    expect(() => readUsername(raw)).toThrow(BAD_USER_INPUT)
  })

  it('takes the longest and refuses one more', () => {
    expect(readUsername('u'.repeat(DB_ACCOUNT_USERNAME_MAX))).toHaveLength(DB_ACCOUNT_USERNAME_MAX)
    expect(() => readUsername('u'.repeat(DB_ACCOUNT_USERNAME_MAX + 1))).toThrow(BAD_USER_INPUT)
  })
})

describe('readRoles', () => {
  it('keeps the order and trims each entry', () => {
    expect(readRoles([' readWrite@app ', 'b', 'a'])).toStrictEqual(['readWrite@app', 'b', 'a'])
  })

  it('takes none', () => {
    expect(readRoles([])).toStrictEqual([])
  })

  it('takes 100 entries and refuses 101', () => {
    expect(readRoles(Array.from({ length: DB_ACCOUNT_ROLES_MAX }, (_, index) => `r${index}`))).toHaveLength(DB_ACCOUNT_ROLES_MAX)
    expect(() => readRoles(Array.from({ length: DB_ACCOUNT_ROLES_MAX + 1 }, (_, index) => `r${index}`))).toThrow(BAD_USER_INPUT)
  })

  it('takes an entry of 500 characters and refuses one of 501', () => {
    expect(readRoles(['r'.repeat(DB_ACCOUNT_ROLE_MAX)])[0]).toHaveLength(DB_ACCOUNT_ROLE_MAX)
    expect(() => readRoles(['r'.repeat(DB_ACCOUNT_ROLE_MAX + 1)])).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['empty', ''],
    ['blank', '  ']
  ])('refuses an %s entry, wherever it is', (_label, entry) => {
    expect(() => readRoles(['a', entry])).toThrow(BAD_USER_INPUT)
    expect(() => readRoles([entry, 'a'])).toThrow(BAD_USER_INPUT)
  })
})

describe('readDbAccountCreate', () => {
  it('reads the username alone and writes nothing else, no password', () => {
    expect(readDbAccountCreate({ idDbInstance: INSTANCE, username: ' root ' })).toStrictEqual({
      values: { username: 'root' },
      password: undefined
    })
  })

  it('reads every field the input names', () => {
    expect(
      readDbAccountCreate({
        idDbInstance: INSTANCE,
        username: 'admin',
        authDatabase: ' admin ',
        hostPattern: ' 10.0.% ',
        roles: [' root '],
        password: FAKE,
        notes: ' n '
      })
    ).toStrictEqual({
      values: { username: 'admin', authDatabase: 'admin', hostPattern: '10.0.%', roles: ['root'], notes: 'n' },
      password: FAKE
    })
  })

  it('does not write the instance: the resolver does, from the id it validated', () => {
    expect(readDbAccountCreate({ idDbInstance: INSTANCE, username: 'a' }).values).not.toHaveProperty('idDbInstance')
  })

  it('answers no password for a null one, as for an absent one', () => {
    expect(readDbAccountCreate({ idDbInstance: INSTANCE, username: 'a', password: null }).password).toBeUndefined()
  })

  it('answers null for a blank authDatabase, hostPattern and notes, and for a null one', () => {
    expect(
      readDbAccountCreate({ idDbInstance: INSTANCE, username: 'a', authDatabase: ' ', hostPattern: '', notes: ' ' }).values
    ).toStrictEqual({ username: 'a', authDatabase: null, hostPattern: null, notes: null })
    expect(
      readDbAccountCreate({ idDbInstance: INSTANCE, username: 'a', authDatabase: null, hostPattern: null, notes: null }).values
    ).toStrictEqual({ username: 'a', authDatabase: null, hostPattern: null, notes: null })
  })

  it('refuses an empty password', () => {
    expect(() => readDbAccountCreate({ idDbInstance: INSTANCE, username: 'a', password: '' })).toThrow(BAD_USER_INPUT)
  })

  it('refuses a blank username', () => {
    expect(() => readDbAccountCreate({ idDbInstance: INSTANCE, username: ' ' })).toThrow(BAD_USER_INPUT)
  })

  it('refuses null roles', () => {
    expect(() => readDbAccountCreate({ idDbInstance: INSTANCE, username: 'a', roles: null })).toThrow(BAD_USER_INPUT)
  })

  it('takes an authDatabase of 64 characters and refuses 65', () => {
    const read = (length: number) =>
      readDbAccountCreate({ idDbInstance: INSTANCE, username: 'a', authDatabase: 'd'.repeat(length) })

    expect(read(DB_ACCOUNT_AUTH_DATABASE_MAX).values.authDatabase).toHaveLength(DB_ACCOUNT_AUTH_DATABASE_MAX)
    expect(() => read(DB_ACCOUNT_AUTH_DATABASE_MAX + 1)).toThrow(BAD_USER_INPUT)
  })

  it('takes a hostPattern of 255 characters and refuses 256', () => {
    const read = (length: number) =>
      readDbAccountCreate({ idDbInstance: INSTANCE, username: 'a', hostPattern: 'h'.repeat(length) })

    expect(read(DB_ACCOUNT_HOST_PATTERN_MAX).values.hostPattern).toHaveLength(DB_ACCOUNT_HOST_PATTERN_MAX)
    expect(() => read(DB_ACCOUNT_HOST_PATTERN_MAX + 1)).toThrow(BAD_USER_INPUT)
  })

  it('refuses a notes text over 10000 characters', () => {
    expect(() => readDbAccountCreate({ idDbInstance: INSTANCE, username: 'a', notes: 'n'.repeat(10_001) })).toThrow(
      BAD_USER_INPUT
    )
  })
})

describe('the host pattern', () => {
  const read = (hostPattern: string) =>
    readDbAccountCreate({ idDbInstance: INSTANCE, username: 'a', hostPattern }).values.hostPattern

  it.each(['%', 'localhost', '10.0.0.%', '192.168.1.0/255.255.255.0', '::1', 'db_1.example-host.test', 'A9'])(
    'accepts %s',
    (pattern) => {
      expect(read(pattern)).toBe(pattern)
    }
  )

  it.each([
    ['a quote', "a'b"],
    ['a double quote', 'a"b'],
    ['a space inside', 'a b'],
    ['a semicolon', 'a;b'],
    ['a backslash', 'a\\b'],
    ['a backtick', 'a`b'],
    ['a dollar', 'a$b'],
    ['an at sign', 'a@b'],
    ['a comma', 'a,b'],
    ['a newline inside', 'a\nb'],
    ['a bad first character', '!a'],
    ['a bad last character', 'a!'],
    ['only a bad character', '*']
  ])('refuses %s', (_label, pattern) => {
    expect(() => read(pattern)).toThrow(BAD_USER_INPUT)
  })
})

describe('readDbAccountUpdate', () => {
  it('writes nothing for an input that names nothing, and leaves the password alone', () => {
    expect(readDbAccountUpdate({})).toStrictEqual({ values: {}, password: undefined })
  })

  it('writes only what is named', () => {
    expect(readDbAccountUpdate({ username: ' x ' })).toStrictEqual({ values: { username: 'x' }, password: undefined })
    expect(readDbAccountUpdate({ notes: ' n ' })).toStrictEqual({ values: { notes: 'n' }, password: undefined })
    expect(readDbAccountUpdate({ roles: ['a'] })).toStrictEqual({ values: { roles: ['a'] }, password: undefined })
    expect(readDbAccountUpdate({ authDatabase: 'admin' })).toStrictEqual({
      values: { authDatabase: 'admin' },
      password: undefined
    })
    expect(readDbAccountUpdate({ hostPattern: 'h' })).toStrictEqual({ values: { hostPattern: 'h' }, password: undefined })
  })

  it('clears authDatabase, hostPattern and notes with null or a blank text', () => {
    expect(readDbAccountUpdate({ authDatabase: null, hostPattern: null, notes: null }).values).toStrictEqual({
      authDatabase: null,
      hostPattern: null,
      notes: null
    })
    expect(readDbAccountUpdate({ authDatabase: ' ', hostPattern: ' ', notes: ' ' }).values).toStrictEqual({
      authDatabase: null,
      hostPattern: null,
      notes: null
    })
  })

  it('replaces the roles with an empty list', () => {
    expect(readDbAccountUpdate({ roles: [] }).values).toStrictEqual({ roles: [] })
  })

  it.each([
    ['username', { username: null }],
    ['roles', { roles: null }],
    ['a blank username', { username: ' ' }]
  ])('refuses a null or blank %s', (_label, input) => {
    expect(() => readDbAccountUpdate(input)).toThrow(BAD_USER_INPUT)
  })

  it('says what the password does: absent leaves it, null removes it, a string stores it', () => {
    expect(readDbAccountUpdate({}).password).toBeUndefined()
    expect(readDbAccountUpdate({ password: null }).password).toBeNull()
    expect(readDbAccountUpdate({ password: FAKE }).password).toBe(FAKE)
  })

  it('refuses an empty password: an empty one is not a removal', () => {
    expect(() => readDbAccountUpdate({ password: '' })).toThrow(BAD_USER_INPUT)
  })
})

describe('applyEngineRules', () => {
  const create = (engine: Parameters<typeof applyEngineRules>[0], values = {}) => applyEngineRules(engine, values, true)
  const update = (engine: Parameters<typeof applyEngineRules>[0], values = {}) => applyEngineRules(engine, values, false)

  it('gives a MongoDB account its authDatabase and refuses a hostPattern, whatever the operation', () => {
    expect(create('mongodb', { authDatabase: 'admin' })).toStrictEqual({ authDatabase: 'admin', hostPattern: null })
    expect(update('mongodb', { authDatabase: 'admin' })).toStrictEqual({ authDatabase: 'admin' })
    expect(() => create('mongodb', { hostPattern: '%' })).toThrow(BAD_USER_INPUT)
    expect(() => update('mongodb', { hostPattern: '%' })).toThrow(BAD_USER_INPUT)
  })

  it.each(['redis', 'postgres', 'mysql'] as const)('refuses an authDatabase on %s, on a create and on an update', (engine) => {
    expect(() => create(engine, { authDatabase: 'admin' })).toThrow(BAD_USER_INPUT)
    expect(() => update(engine, { authDatabase: 'admin' })).toThrow(BAD_USER_INPUT)
  })

  it.each(['redis', 'postgres', 'mongodb'] as const)('refuses a hostPattern on %s, on a create and on an update', (engine) => {
    expect(() => create(engine, { hostPattern: '%' })).toThrow(BAD_USER_INPUT)
    expect(() => update(engine, { hostPattern: '%' })).toThrow(BAD_USER_INPUT)
  })

  it.each(['redis', 'postgres', 'mongodb'] as const)('accepts a null authDatabase and hostPattern on %s', (engine) => {
    expect(update(engine, { hostPattern: null })).toStrictEqual({ hostPattern: null })
    expect(update(engine, { authDatabase: null })).toStrictEqual({ authDatabase: null })
  })

  it.each(['redis', 'postgres', 'mongodb'] as const)(
    'writes a null hostPattern on a create for %s, and nothing on an update',
    (engine) => {
      expect(create(engine, { username: 'a' })).toStrictEqual({ username: 'a', hostPattern: null })
      expect(update(engine, { username: 'a' })).toStrictEqual({ username: 'a' })
    }
  )

  it('gives a MySQL account the % host when none is named on a create', () => {
    expect(create('mysql', { username: 'a' })).toStrictEqual({ username: 'a', hostPattern: '%' })
  })

  it('gives a MySQL account the % host when it is cleared, on a create and on an update', () => {
    expect(create('mysql', { hostPattern: null })).toStrictEqual({ hostPattern: '%' })
    expect(update('mysql', { hostPattern: null })).toStrictEqual({ hostPattern: '%' })
  })

  it('keeps a MySQL host pattern that is named, and leaves an absent one alone on an update', () => {
    expect(create('mysql', { hostPattern: '10.%' })).toStrictEqual({ hostPattern: '10.%' })
    expect(update('mysql', { hostPattern: '10.%' })).toStrictEqual({ hostPattern: '10.%' })
    expect(update('mysql', { username: 'a' })).toStrictEqual({ username: 'a' })
  })

  it('does not change the object it is given', () => {
    const values = { username: 'a' }

    create('mysql', values)
    create('postgres', values)

    expect(values).toStrictEqual({ username: 'a' })
  })
})

describe('toDbAccount', () => {
  const CREATED = new Date('2026-11-28T10:00:00.123Z')
  const UPDATED = new Date('2026-11-28T11:30:00.456Z')
  const SECRET = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0009'
  const row = {
    id: '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002',
    idDbInstance: INSTANCE,
    username: 'root',
    authDatabase: 'admin',
    hostPattern: null,
    roles: ['root', 'my-own-role'],
    idSecret: SECRET,
    notes: 'n',
    createdAt: CREATED,
    updatedAt: UPDATED
  }

  it('answers every field, the roles sorted by what the engine knows, and the ids and times as text', () => {
    expect(toDbAccount(row, 'mongodb')).toStrictEqual({
      id: row.id,
      idDbInstance: INSTANCE,
      username: 'root',
      authDatabase: 'admin',
      hostPattern: null,
      roles: ['root', 'my-own-role'],
      hasPassword: true,
      secretId: SECRET,
      knownRoles: ['root'],
      unknownRoles: ['my-own-role'],
      notes: 'n',
      createdAt: '2026-11-28T10:00:00.123Z',
      updatedAt: '2026-11-28T11:30:00.456Z'
    })
  })

  it('says there is no password for an account with no secret, and names no secret', () => {
    expect(toDbAccount({ ...row, idSecret: null }, 'mongodb')).toMatchObject({ hasPassword: false, secretId: null })
  })

  it('checks the roles against the catalogue of the instance engine', () => {
    expect(toDbAccount(row, 'postgres')).toMatchObject({ knownRoles: [], unknownRoles: ['root', 'my-own-role'] })
  })

  it('never carries a field that is not in the answer', () => {
    expect(Object.keys(toDbAccount(row, 'mongodb')).sort()).toStrictEqual(
      [
        'authDatabase',
        'createdAt',
        'hasPassword',
        'hostPattern',
        'id',
        'idDbInstance',
        'knownRoles',
        'notes',
        'roles',
        'secretId',
        'unknownRoles',
        'updatedAt',
        'username'
      ].sort()
    )
  })
})
