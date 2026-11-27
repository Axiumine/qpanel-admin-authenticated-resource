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

export interface FakeDb {
  readonly db: Kysely<Database>
  /** The SQL text of every statement that reached the driver, in order. */
  readonly statements: string[]
  /** Counts `destroy` calls, so a test can see the pool closed. */
  readonly destroyed: { count: number }
}

/** A Kysely over a driver that records the SQL and answers an empty result, or fails every statement. */
export function createFakeDb(options: { fails?: boolean } = {}): FakeDb {
  const statements: string[] = []
  const destroyed = { count: 0 }

  const connection: DatabaseConnection = {
    executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
      statements.push(compiled.sql)

      return options.fails === true ? Promise.reject(new Error('postgres is down')) : Promise.resolve({ rows: [] })
    },
    async *streamQuery() {
      throw new Error('not used')
    }
  }

  const driver: Driver = {
    init: () => Promise.resolve(),
    acquireConnection: () => Promise.resolve(connection),
    beginTransaction: () => Promise.resolve(),
    commitTransaction: () => Promise.resolve(),
    rollbackTransaction: () => Promise.resolve(),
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

  return { db: createDatabaseFromDialect(dialect), statements, destroyed }
}
