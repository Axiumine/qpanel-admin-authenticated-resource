import { sql } from 'kysely'
import { describe, expect, it } from 'vitest'

import { appDatabaseCounts, engineCounts, staleCredentialCounts } from '../../src/modules/stats/grid.mts'
import { readAll, readOne } from '../../src/modules/stats/sql.mts'
import { createFakeDb } from '../support/fakeDb.mts'

describe('engineCounts', () => {
  it('turns the text of each count into a number, row by row, in the order given', () => {
    expect(
      engineCounts([
        { engine: 'mysql', instances: '4', nodes: '9' },
        { engine: 'redis', instances: '0', nodes: '3' }
      ])
    ).toStrictEqual([
      { engine: 'mysql', instances: 4, nodes: 9 },
      { engine: 'redis', instances: 0, nodes: 3 }
    ])
  })

  it('answers no entry for no row: the zero entries are the statement’s', () => {
    expect(engineCounts([])).toStrictEqual([])
  })
})

describe('appDatabaseCounts', () => {
  it('turns the text of each count into a number and keeps the engine, the environment and null for shared', () => {
    expect(
      appDatabaseCounts([
        { engine: 'postgres', environment: null, databases: '1', users: '0' },
        { engine: 'redis', environment: 'staging', databases: '0', users: '3' }
      ])
    ).toStrictEqual([
      { engine: 'postgres', environment: null, databases: 1, users: 0 },
      { engine: 'redis', environment: 'staging', databases: 0, users: 3 }
    ])
  })

  it('answers no entry for no row', () => {
    expect(appDatabaseCounts([])).toStrictEqual([])
  })
})

describe('staleCredentialCounts', () => {
  it('turns the text of each count into a number, in the order given, and adds them up', () => {
    expect(
      staleCredentialCounts([
        { purpose: 'app_database_user.password', secrets: '12' },
        { purpose: 'db_account.password', secrets: '30' }
      ])
    ).toStrictEqual({
      total: 42,
      byPurpose: [
        { purpose: 'app_database_user.password', count: 12 },
        { purpose: 'db_account.password', count: 30 }
      ]
    })
  })

  it('answers a total of 0 and no entry for no row', () => {
    expect(staleCredentialCounts([])).toStrictEqual({ total: 0, byPurpose: [] })
  })
})

describe('readOne and readAll', () => {
  it('read the first row of a statement, and every row', async () => {
    const { db } = createFakeDb({ rows: () => [{ n: '1' }, { n: '2' }] })

    expect(await readOne(db, sql<{ n: string }>`select 1`)).toStrictEqual({ n: '1' })
    expect(await readAll(db, sql<{ n: string }>`select 1`)).toStrictEqual([{ n: '1' }, { n: '2' }])
  })

  it('refuse a statement that answers no row where one is always answered, with a fixed message', async () => {
    const { db } = createFakeDb({ rows: () => [] })

    await expect(readOne(db, sql`select 1`)).rejects.toThrow(new Error('A statistics statement answered no row.'))
    expect(await readAll(db, sql`select 1`)).toStrictEqual([])
  })
})
