import { createDatabase } from '@thedoctorweb_agency/qpanel-common/db/createDatabase'
import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import pg from 'pg'
import { afterEach, beforeEach } from 'vitest'

import { requireEnv } from './env.mts'

/** The one role and the one database the integration tests may use. Migrated already; this suite never runs DDL. */
const TEST_ROLE = 'qpanel_test_app'
const TEST_DATABASE = 'qpanel_test'

/**
 * `DATABASE_URL_TEST`, after checking that it names the app role of the test database and nothing else: never a
 * migrator, never a superuser, never another environment's database. The message names what is expected, never the URL.
 */
export function testDatabaseUrl(): string {
  const value = requireEnv('DATABASE_URL_TEST')
  const url = new URL(value)

  if (decodeURIComponent(url.username) !== TEST_ROLE || url.pathname !== `/${TEST_DATABASE}`) {
    throw new Error(
      `DATABASE_URL_TEST is not ${TEST_ROLE} on ${TEST_DATABASE}: the integration tests use that role and no other.`
    )
  }

  return value
}

/**
 * A Kysely instance over the test database, two connections at most: the app role is limited to 40 connections for the four
 * services and for every test run at once, Stryker's workers included.
 */
export function openTestDatabase(): Kysely<Database> {
  return createDatabase({
    connectionString: testDatabaseUrl(),
    max: 2,
    applicationName: 'qpanel-admin-authenticated-resource-test'
  })
}

/**
 * The key of the PostgreSQL advisory lock every test that touches the `admin` singleton holds while it does. ⚠️ **One lock
 * for the table, not one per test**: `admin` has one row, ever, and `qpanel_test` is shared by the four services' suites
 * and by every Stryker worker. Two tests that each insert "the" admin would fail on the constraint, or worse, pass by luck.
 * ⚠️ The same key as qpanel-public-authorization's `ADMIN_LOCK_KEY`: change them together.
 */
export const ADMIN_LOCK_KEY = 4_141_000_001

/** Waits for an advisory lock, and fails loudly instead of waiting for ever behind a worker that died holding it. */
const LOCK_WAIT_MS = 100_000

/**
 * What a hook that takes a lock is given: longer than the wait, so that what ends a hopeless wait is the lock's own message and
 * not the test runner's (30 s by configuration), which says nothing about a lock.
 */
export const LOCK_HOOK_MS = LOCK_WAIT_MS + 20_000

export interface AdminLock {
  release(): Promise<void>
}

/**
 * Takes the advisory lock `key` on a connection of its own: an advisory lock belongs to the session that took it, and a pooled
 * connection could be handed to someone else between the lock and the unlock. Closing the connection releases the lock, which
 * is also what happens when a worker is killed.
 */
async function acquireLock(key: number, what: string): Promise<AdminLock> {
  const client = new pg.Client({
    connectionString: testDatabaseUrl(),
    application_name: 'qpanel-admin-authenticated-resource-test-lock'
  })

  await client.connect()

  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for the ${what} lock: another test run holds it.`))
    }, LOCK_WAIT_MS)
  })

  try {
    // ⚠️ This connection only. The app role cancels a statement after 15 s (`sql/bootstrap.sql`), and waiting behind another
    // worker's test is a statement: a cancelled wait fails a test that never ran, which a mutation run counts as a kill. The
    // timer above bounds the wait instead.
    await client.query('SET statement_timeout = 0')
    await Promise.race([client.query('SELECT pg_advisory_lock($1)', [key]), timeout])
  } catch (error) {
    await client.end()
    throw error
  } finally {
    clearTimeout(timer)
  }

  return { release: () => client.end() }
}

/** The admin lock: see `ADMIN_LOCK_KEY`. */
export function acquireAdminLock(): Promise<AdminLock> {
  return acquireLock(ADMIN_LOCK_KEY, 'admin')
}

/**
 * The key of the lock the statistics' integration test holds from its first row to its last: the figures it checks are global (the
 * revenue ranking, the expiry windows), so no other run of the same file may have rows in the tables at the same time. Its rows are
 * all named `test-stats-…`, and the file deletes every such row it finds first, which is what clears the leavings of a killed run.
 */
export const STATS_LOCK_KEY = 4_143_000_010

/** The statistics lock: see `STATS_LOCK_KEY`. */
export function acquireStatsLock(): Promise<AdminLock> {
  return acquireLock(STATS_LOCK_KEY, 'statistics')
}

/**
 * For a test file whose tests read or write the `admin` row: every test starts with the table empty, under the lock, and
 * leaves it empty. Emptying it first (not only afterwards) is what makes the file tolerate a mutant that was killed half way
 * and left a row behind. `qpanel_test` holds no real data, and the lock keeps this from deleting another test's row.
 */
export function useEmptyAdminTable(db: () => Kysely<Database>): void {
  let lock: AdminLock | undefined

  beforeEach(async () => {
    lock = await acquireAdminLock()
    await db().deleteFrom('admin').execute()
  }, LOCK_HOOK_MS)

  afterEach(async () => {
    try {
      await db().deleteFrom('admin').execute()
    } finally {
      await lock?.release()
      lock = undefined
    }
  })
}
