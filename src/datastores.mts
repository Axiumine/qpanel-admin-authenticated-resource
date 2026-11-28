import { createDatabase, type DatabaseOptions } from '@thedoctorweb_agency/qpanel-common/db/createDatabase'
import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Kysely } from 'kysely'

import type { Config } from './config.mts'
import type { AppRedis } from './context.mts'
import type { ErrorReporter } from './errors/report.mts'

/** The two datastores of the service, open, and the way to close them. */
export interface Datastores {
  readonly redis: AppRedis
  readonly db: Kysely<Database>
  close(): Promise<void>
}

export type OpenDatastores = (config: Config, report: ErrorReporter) => Promise<Datastores>

export const APPLICATION_NAME = 'qpanel-admin-authenticated-resource'

/**
 * The most connections the pool opens; a query that finds them all busy waits for one. The app role may hold 40 in all
 * (`sql/bootstrap.sql` of `qpanel-db-setup`), shared by every service that uses PostgreSQL, and on `qpanel_test` by every
 * test run. `pg`'s default of 10 would let this service take a quarter of them: a single admin needs few at a time, as in the
 * public authorization service.
 */
export const DATABASE_POOL_SIZE = 5

/** The Redis connection the service uses: the client, and how to connect and disconnect it. */
export interface RedisConnection {
  readonly client: AppRedis
  connect(): Promise<void>
  disconnect(): Promise<void>
}

/** What `openDatastores` is built from, so a unit test can hand it fakes and the real thing is wired in one place. */
export interface DatastoreDrivers {
  redis(): Promise<RedisConnection>
  createDatabase(options: DatabaseOptions): Kysely<Database>
}

/**
 * The open sequence, over `drivers`:
 *
 * - PostgreSQL first (a pool connects lazily, so this cannot fail on a reachable URL), then Redis. A Redis that does not
 *   connect destroys the pool before the error goes on.
 * - `close()` closes both, a failure to close the first not stopping the second, and reports each failure.
 */
export function createOpenDatastores(drivers: DatastoreDrivers): OpenDatastores {
  return async (config, report) => {
    const db = drivers.createDatabase({
      connectionString: config.databaseUrl,
      max: DATABASE_POOL_SIZE,
      applicationName: APPLICATION_NAME,
      onPoolError: report
    })
    const redis = await drivers.redis().catch(async (error: unknown) => {
      await db.destroy()
      throw error
    })

    try {
      await redis.connect()
    } catch (error) {
      await db.destroy()
      throw error
    }

    return {
      redis: redis.client,
      db,
      async close() {
        const results = await Promise.allSettled([redis.disconnect(), db.destroy()])

        for (const result of results) {
          if (result.status === 'rejected') report(result.reason)
        }
      }
    }
  }
}

/**
 * The real drivers. Redis is `@axiumine/koa-utils`' `redisClient`, a module-level singleton that reads `REDIS_*` from
 * `process.env` when the module first loads: it is imported here, when the service opens its datastores, after the
 * environment is loaded, and never at the top of a file. `REDIS_KEY` is not read by the client; every key of this service
 * comes from the keyspace. PostgreSQL is qpanel-common's factory, which keeps the connection string out of every error.
 */
export const openDatastores: OpenDatastores = createOpenDatastores({
  async redis() {
    const { redisClient, RedisConnect, RedisDisconnect } = await import('@axiumine/koa-utils/dataSources/Redis')

    return { client: redisClient as unknown as AppRedis, connect: RedisConnect, disconnect: RedisDisconnect }
  },
  createDatabase
})
