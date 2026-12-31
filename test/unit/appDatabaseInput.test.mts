import type { DbEngine, DbTopology } from '@axiumine/qpanel-common/db/schema'
import { describe, expect, it } from 'vitest'

import { APP_DATABASE_NAME_MAX, readAppDatabaseName } from '../../src/modules/appDatabase/input.mts'
import { type AppDatabaseUserRow, toAppDatabase, toAppDatabaseUser } from '../../src/modules/appDatabase/model.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

/** The instance a name is read for. */
const on = (engine: DbEngine, topology: DbTopology = 'standalone') => ({ engine, topology })

describe('the name limits', () => {
  it('are the ones of the brief', () => {
    expect(APP_DATABASE_NAME_MAX).toStrictEqual({ postgres: 63, mysql: 64, mongodb: 63, neo4j: 63, qdrant: 255 })
  })
})

describe('readAppDatabaseName for PostgreSQL', () => {
  it('trims, and keeps case and punctuation, which the builders escape', () => {
    expect(readAppDatabaseName(on('postgres'), '  My-App.DB_1 ')).toBe('My-App.DB_1')
  })

  it('takes 63 characters and refuses 64', () => {
    expect(readAppDatabaseName(on('postgres'), 'a'.repeat(63))).toHaveLength(63)
    expect(() => readAppDatabaseName(on('postgres'), 'a'.repeat(64))).toThrow(BAD_USER_INPUT)
  })

  it('counts bytes: 32 two-byte characters are 64 bytes', () => {
    expect(readAppDatabaseName(on('postgres'), 'é'.repeat(31))).toHaveLength(31)
    expect(() => readAppDatabaseName(on('postgres'), 'é'.repeat(32))).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['one with a NUL', 'a\u0000b']
  ])('refuses %s', (_label, raw) => {
    expect(() => readAppDatabaseName(on('postgres'), raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readAppDatabaseName for MySQL', () => {
  it('takes 64 characters and refuses 65', () => {
    expect(readAppDatabaseName(on('mysql'), 'a'.repeat(64))).toHaveLength(64)
    expect(() => readAppDatabaseName(on('mysql'), 'a'.repeat(65))).toThrow(BAD_USER_INPUT)
  })

  it('counts characters, not bytes: 64 two-byte characters are allowed', () => {
    expect(readAppDatabaseName(on('mysql'), 'é'.repeat(64))).toHaveLength(64)
  })

  it('keeps the punctuation the other engines would refuse, which the builders escape', () => {
    expect(readAppDatabaseName(on('mysql'), ' my app.$1 ')).toBe('my app.$1')
  })

  it('keeps what Qdrant alone refuses in a collection name', () => {
    expect(readAppDatabaseName(on('mysql'), 'a<b>c:d"e/f|g?h*i')).toBe('a<b>c:d"e/f|g?h*i')
  })

  it.each([
    ['empty', ''],
    ['blank', '  '],
    ['one with a NUL', 'a\u0000b']
  ])('refuses %s', (_label, raw) => {
    expect(() => readAppDatabaseName(on('mysql'), raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readAppDatabaseName for MongoDB', () => {
  it('trims and keeps letters, digits, hyphens and underscores', () => {
    expect(readAppDatabaseName(on('mongodb'), ' my_app-1 ')).toBe('my_app-1')
  })

  it('takes 63 bytes and refuses 64, counting bytes', () => {
    expect(readAppDatabaseName(on('mongodb'), 'a'.repeat(63))).toHaveLength(63)
    expect(() => readAppDatabaseName(on('mongodb'), 'a'.repeat(64))).toThrow(BAD_USER_INPUT)
    expect(() => readAppDatabaseName(on('mongodb'), 'é'.repeat(32))).toThrow(BAD_USER_INPUT)
  })

  it.each(['/', '\\', '.', ' ', '"', '$', '*', '<', '>', ':', '|', '?'])('refuses %j anywhere in the name', (char) => {
    expect(() => readAppDatabaseName(on('mongodb'), `a${char}b`)).toThrow(BAD_USER_INPUT)

    // a space at either end is trimmed away before the name is looked at
    if (char === ' ') return

    expect(() => readAppDatabaseName(on('mongodb'), `${char}ab`)).toThrow(BAD_USER_INPUT)
    expect(() => readAppDatabaseName(on('mongodb'), `ab${char}`)).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['empty', ''],
    ['blank', '  '],
    ['one with a NUL', 'a\u0000b']
  ])('refuses %s', (_label, raw) => {
    expect(() => readAppDatabaseName(on('mongodb'), raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readAppDatabaseName for Redis', () => {
  it.each(Array.from({ length: 16 }, (_, index) => String(index)))('takes the database index %s', (index) => {
    expect(readAppDatabaseName(on('redis'), index)).toBe(index)
  })

  it('trims', () => {
    expect(readAppDatabaseName(on('redis'), ' 5 ')).toBe('5')
  })

  it.each(['replica_set', 'sentinel'] as const)('takes any of the sixteen indexes on a %s instance too', (topology) => {
    expect(readAppDatabaseName(on('redis', topology), '1')).toBe('1')
    expect(readAppDatabaseName(on('redis', topology), '15')).toBe('15')
  })

  it('takes the index 0 on a cluster, trimmed too', () => {
    expect(readAppDatabaseName(on('redis', 'cluster'), '0')).toBe('0')
    expect(readAppDatabaseName(on('redis', 'cluster'), ' 0 ')).toBe('0')
  })

  it.each([...Array.from({ length: 15 }, (_, index) => String(index + 1)), '16', '00', '', 'cache'])(
    'refuses %j on a cluster, which has database 0 alone',
    (raw) => {
      expect(() => readAppDatabaseName(on('redis', 'cluster'), raw)).toThrow(BAD_USER_INPUT)
    }
  )

  it.each(['postgres', 'mysql'] as const)('leaves the names of a %s cluster to the rules of its engine', (engine) => {
    expect(readAppDatabaseName(on(engine, 'cluster'), 'app')).toBe('app')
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
    expect(() => readAppDatabaseName(on('redis'), raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readAppDatabaseName for Neo4j', () => {
  it('trims, and answers the name in lower case, as it is stored', () => {
    expect(readAppDatabaseName(on('neo4j'), '  My-App.DB1 ')).toBe('my-app.db1')
    expect(readAppDatabaseName(on('neo4j', 'cluster'), 'ABC')).toBe('abc')
  })

  it('takes 3 to 63 characters', () => {
    expect(readAppDatabaseName(on('neo4j'), 'abc')).toBe('abc')
    expect(readAppDatabaseName(on('neo4j'), 'a'.repeat(63))).toHaveLength(63)
    expect(() => readAppDatabaseName(on('neo4j'), 'ab')).toThrow(BAD_USER_INPUT)
    expect(() => readAppDatabaseName(on('neo4j'), 'a'.repeat(64))).toThrow(BAD_USER_INPUT)
  })

  it.each(['neo4j', 'sys', 'mysystem', 'a-system'])('takes %j, which only holds or starts to spell the prefix', (raw) => {
    expect(readAppDatabaseName(on('neo4j'), raw)).toBe(raw)
  })

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['one that starts with a digit', '1abc'],
    ['one that starts with a dot', '.abc'],
    ['one that starts with a hyphen', '-abc'],
    ['one with an underscore', 'my_app'],
    ['one with a space', 'my app'],
    ['one with an accented letter', 'caffè'],
    ['one with the Kelvin sign, which lower-cases to a k', '\u212Aelvin'],
    ['one with a NUL', 'abc\u0000'],
    ['system', 'system'],
    ['a name with the prefix system', 'systemdb'],
    ['the prefix system in another case', 'SysTem-1']
  ])('refuses %s', (_label, raw) => {
    expect(() => readAppDatabaseName(on('neo4j'), raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readAppDatabaseName for Qdrant', () => {
  it('trims, and keeps case, spaces inside and other punctuation', () => {
    expect(readAppDatabaseName(on('qdrant'), '  My Docs_v1.2-$é ')).toBe('My Docs_v1.2-$é')
  })

  it('takes 1 to 255 characters, counting characters and not bytes', () => {
    expect(readAppDatabaseName(on('qdrant'), 'a')).toBe('a')
    expect(readAppDatabaseName(on('qdrant'), 'é'.repeat(255))).toHaveLength(255)
    expect(() => readAppDatabaseName(on('qdrant'), 'a'.repeat(256))).toThrow(BAD_USER_INPUT)
  })

  it.each(['<', '>', ':', '"', '/', '\\', '|', '?', '*', '\u0000', '\u0001', '\t', '\n', '\u001F', '\u007F', '\u0085'])(
    'refuses %j anywhere in the name',
    (char) => {
      expect(() => readAppDatabaseName(on('qdrant'), `a${char}b`)).toThrow(BAD_USER_INPUT)
    }
  )

  it.each([
    ['empty', ''],
    ['blank', '  ']
  ])('refuses %s', (_label, raw) => {
    expect(() => readAppDatabaseName(on('qdrant'), raw)).toThrow(BAD_USER_INPUT)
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
    authDatabase: 'admin',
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
      authDatabase: 'admin',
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
