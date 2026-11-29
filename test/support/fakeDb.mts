import { createDatabaseFromDialect } from '@thedoctorweb_agency/qpanel-common/db/createDatabase'
import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import {
  type CompiledQuery,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult
} from 'kysely'

export interface FakeDbOptions {
  /** Fails every statement. */
  readonly fails?: boolean
  /** Fails the statements whose SQL matches. */
  readonly failsOn?: RegExp
  /** What a failing statement throws: a driver error with a SQLSTATE `code`, say. An `Error('postgres is down')` by default. */
  readonly failure?: unknown
  /** Runs as a transaction commits: what happens at that moment in the world around the database. */
  readonly onCommit?: () => void
  /** The rows a statement answers, by its SQL. Column names are the database's (snake_case): `CamelCasePlugin` renames them. */
  readonly rows?: (sql: string) => readonly Record<string, unknown>[]
}

export interface FakeDb {
  readonly db: Kysely<Database>
  /** The SQL text of every statement that reached the driver, in order. */
  readonly statements: string[]
  /** Every statement with the parameters it was sent with, in order. */
  readonly queries: { readonly sql: string; readonly parameters: readonly unknown[] }[]
  /** `begin`, `commit` and `rollback`, in order: what the driver was asked to do with transactions. */
  readonly transactions: string[]
  /** Counts `destroy` calls, so a test can see the pool closed. */
  readonly destroyed: { count: number }
}

/** A Kysely over a driver that records the SQL, answers the rows a test scripts (none by default), or fails statements. */
export function createFakeDb(options: FakeDbOptions = {}): FakeDb {
  const statements: string[] = []
  const queries: { sql: string; parameters: readonly unknown[] }[] = []
  const transactions: string[] = []
  const destroyed = { count: 0 }

  const connection: DatabaseConnection = {
    executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
      statements.push(compiled.sql)
      queries.push({ sql: compiled.sql, parameters: compiled.parameters })

      if (options.fails === true || options.failsOn?.test(compiled.sql) === true)
        return Promise.reject(options.failure ?? new Error('postgres is down'))

      return Promise.resolve({ rows: [...(options.rows?.(compiled.sql) ?? [])] as R[] })
    },
    async *streamQuery() {
      throw new Error('not used')
    }
  }

  const driver: Driver = {
    init: () => Promise.resolve(),
    acquireConnection: () => Promise.resolve(connection),
    beginTransaction: () => {
      transactions.push('begin')

      return Promise.resolve()
    },
    commitTransaction: () => {
      transactions.push('commit')
      options.onCommit?.()

      return Promise.resolve()
    },
    rollbackTransaction: () => {
      transactions.push('rollback')

      return Promise.resolve()
    },
    releaseConnection: () => Promise.resolve(),
    destroy: () => {
      destroyed.count += 1

      return Promise.resolve()
    }
  }

  const dialect: Dialect = {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => driver,
    createIntrospector: (db) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler()
  }

  return { db: createDatabaseFromDialect(dialect), statements, queries, transactions, destroyed }
}
