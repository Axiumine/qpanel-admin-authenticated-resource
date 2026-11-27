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
