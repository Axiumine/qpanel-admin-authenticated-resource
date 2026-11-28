import { describe, expect, it } from 'vitest'

import { APP_DATABASE_NAME_MAX, readAppDatabaseName } from '../../src/modules/appDatabase/input.mts'
import { type AppDatabaseUserRow, toAppDatabase, toAppDatabaseUser } from '../../src/modules/appDatabase/model.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

describe('the name limits', () => {
  it('are the ones of the brief', () => {
    expect(APP_DATABASE_NAME_MAX).toStrictEqual({ postgres: 63, mysql: 64, mongodb: 63 })
  })
})

describe('readAppDatabaseName for PostgreSQL', () => {
  it('trims, and keeps case and punctuation, which the builders escape', () => {
    expect(readAppDatabaseName('postgres', '  My-App.DB_1 ')).toBe('My-App.DB_1')
  })

  it('takes 63 characters and refuses 64', () => {
    expect(readAppDatabaseName('postgres', 'a'.repeat(63))).toHaveLength(63)
    expect(() => readAppDatabaseName('postgres', 'a'.repeat(64))).toThrow(BAD_USER_INPUT)
  })

  it('counts bytes: 32 two-byte characters are 64 bytes', () => {
    expect(readAppDatabaseName('postgres', 'é'.repeat(31))).toHaveLength(31)
    expect(() => readAppDatabaseName('postgres', 'é'.repeat(32))).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['one with a NUL', 'a\u0000b']
  ])('refuses %s', (_label, raw) => {
    expect(() => readAppDatabaseName('postgres', raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readAppDatabaseName for MySQL', () => {
  it('takes 64 characters and refuses 65', () => {
    expect(readAppDatabaseName('mysql', 'a'.repeat(64))).toHaveLength(64)
    expect(() => readAppDatabaseName('mysql', 'a'.repeat(65))).toThrow(BAD_USER_INPUT)
  })

  it('counts characters, not bytes: 64 two-byte characters are allowed', () => {
    expect(readAppDatabaseName('mysql', 'é'.repeat(64))).toHaveLength(64)
  })

  it('keeps the punctuation the other engines would refuse, which the builders escape', () => {
    expect(readAppDatabaseName('mysql', ' my app.$1 ')).toBe('my app.$1')
  })

  it.each([
    ['empty', ''],
    ['blank', '  '],
    ['one with a NUL', 'a\u0000b']
  ])('refuses %s', (_label, raw) => {
    expect(() => readAppDatabaseName('mysql', raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readAppDatabaseName for MongoDB', () => {
  it('trims and keeps letters, digits, hyphens and underscores', () => {
    expect(readAppDatabaseName('mongodb', ' my_app-1 ')).toBe('my_app-1')
  })

  it('takes 63 bytes and refuses 64, counting bytes', () => {
    expect(readAppDatabaseName('mongodb', 'a'.repeat(63))).toHaveLength(63)
    expect(() => readAppDatabaseName('mongodb', 'a'.repeat(64))).toThrow(BAD_USER_INPUT)
    expect(() => readAppDatabaseName('mongodb', 'é'.repeat(32))).toThrow(BAD_USER_INPUT)
  })

  it.each(['/', '\\', '.', ' ', '"', '$', '*', '<', '>', ':', '|', '?'])('refuses %j anywhere in the name', (char) => {
    expect(() => readAppDatabaseName('mongodb', `a${char}b`)).toThrow(BAD_USER_INPUT)

    // a space at either end is trimmed away before the name is looked at
    if (char === ' ') return

    expect(() => readAppDatabaseName('mongodb', `${char}ab`)).toThrow(BAD_USER_INPUT)
    expect(() => readAppDatabaseName('mongodb', `ab${char}`)).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['empty', ''],
    ['blank', '  '],
    ['one with a NUL', 'a\u0000b']
  ])('refuses %s', (_label, raw) => {
    expect(() => readAppDatabaseName('mongodb', raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readAppDatabaseName for Redis', () => {
  it.each(Array.from({ length: 16 }, (_, index) => String(index)))('takes the database index %s', (index) => {
    expect(readAppDatabaseName('redis', index)).toBe(index)
  })

  it('trims', () => {
    expect(readAppDatabaseName('redis', ' 5 ')).toBe('5')
  })

  it.each([
    ['one past the last', '16'],
    ['a negative one', '-1'],
    ['a signed one', '+1'],
    ['a leading zero', '01'],
    ['two zeros', '00'],
    ['a decimal', '1.5'],
    ['a word', 'cache'],
    ['text before the digits', 'x15'],
    ['text after the digits', '15x'],
    ['a space inside', '1 5'],
    ['empty', ''],
    ['blank', '  '],
    ['a long number', '100']
  ])('refuses %s', (_label, raw) => {
    expect(() => readAppDatabaseName('redis', raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('toAppDatabase', () => {
  it('answers the columns and the times as ISO text, with no users until they are read', () => {
    expect(
      toAppDatabase({
        id: 'd',
        idDbInstance: 'i',
        name: 'app',
        createdAt: new Date('2026-11-28T10:00:00.123Z'),
        updatedAt: new Date('2026-11-28T11:30:00.456Z')
      })
    ).toStrictEqual({
      id: 'd',
      idDbInstance: 'i',
      name: 'app',
      createdAt: '2026-11-28T10:00:00.123Z',
      updatedAt: '2026-11-28T11:30:00.456Z'
    })
  })
})

describe('toAppDatabaseUser', () => {
  const row: AppDatabaseUserRow = {
    id: 'u',
    idAppDatabase: 'd',
    username: 'app',
    hostPattern: null,
    roles: ['readWrite@app', 'my-own-role'],
    idSecret: 's',
    notes: 'n',
    createdAt: new Date('2026-11-28T10:00:00.123Z'),
    updatedAt: new Date('2026-11-28T11:30:00.456Z'),
    databaseName: 'app',
    idDbInstance: 'i',
    instanceName: 'mongo-main',
    engine: 'mongodb'
  }

  it('answers every field, the joined names and the roles split by the engine catalogue', () => {
    expect(toAppDatabaseUser(row)).toStrictEqual({
      id: 'u',
      idAppDatabase: 'd',
      databaseName: 'app',
      idDbInstance: 'i',
      instanceName: 'mongo-main',
      engine: 'mongodb',
      username: 'app',
      hostPattern: null,
      roles: ['readWrite@app', 'my-own-role'],
      hasPassword: true,
      secretId: 's',
      knownRoles: ['readWrite@app'],
      unknownRoles: ['my-own-role'],
      notes: 'n',
      createdAt: '2026-11-28T10:00:00.123Z',
      updatedAt: '2026-11-28T11:30:00.456Z'
    })
  })

  it('says there is no password for a user with no secret, and names none', () => {
    expect(toAppDatabaseUser({ ...row, idSecret: null })).toMatchObject({ hasPassword: false, secretId: null })
  })

  it('checks the roles against the catalogue of the engine of the instance', () => {
    expect(toAppDatabaseUser({ ...row, engine: 'postgres' })).toMatchObject({
      knownRoles: [],
      unknownRoles: ['readWrite@app', 'my-own-role']
    })
  })
})
