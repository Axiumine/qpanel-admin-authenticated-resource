import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { MasterKeyRing } from '@thedoctorweb_agency/qpanel-common/encryption/masterKeyRing'
import type { Keyspace } from '@thedoctorweb_agency/qpanel-common/session/keyspace'
import type { SessionStore } from '@thedoctorweb_agency/qpanel-common/session/sessionData'
import type { Kysely } from 'kysely'

import type { ErrorReporter } from './errors/report.mts'

/**
 * The admin account's id. `admin` is a singleton table whose one row has id 1 (`qpanel-db-setup`), and every session that
 * qpanel-common writes carries it as `adminId`. A session with any other id is not the admin's.
 */
// TODO(common): qpanel-common should export this constant (0.2.0), so the services do not each spell the singleton's id.
export const ADMIN_ID = '1'

/**
 * The Redis commands this service uses, and no more. The real client is `@axiumine/koa-utils`' cluster client; a unit test
 * passes a stub with these members. `ping` is the health probe. The rest is what qpanel-common's session and rate-limit
 * helpers take. Never a multi-key command: on a cluster it fails with CROSSSLOT.
 */
export type AppRedis = Pick<SessionStore, 'hGetAll' | 'ttl' | 'incr' | 'expire'> & { ping(): Promise<unknown> }

/** What the service holds for its whole life, built once at boot and shared by every request. */
export interface AppDeps {
  readonly redis: AppRedis
  /** PostgreSQL as the `qpanel_<env>_app` role (data access, no DDL). */
  readonly db: Kysely<Database>
  /** The keys of the session keyspace under `REDIS_KEY`. Every Redis key of this service comes from it. */
  readonly keys: Keyspace
  /**
   * The master key ring, read once at boot from `QPANEL_MASTER_KEY_PATH`. Unused until `revealSecret` lands (README,
   * "Preparing revealSecret"); it is loaded now so a service that cannot read it never starts.
   */
  readonly masterKeyRing: MasterKeyRing
  /** The clock, in epoch milliseconds. Injected so nothing in a resolver reads the global one. */
  readonly now: () => number
  readonly report: ErrorReporter
}

/** The authenticated admin session of one request. Holds no token: only the key its access hash lives under. */
export interface AuthSession {
  readonly adminId: string
  /** Everything the access hash holds besides `adminId`: what the login service chose to carry (the email, today). */
  readonly claims: Readonly<Record<string, string>>
  /** The Redis key of the access hash (`keys.session(token)`): where the remaining lifetime of the session is read. */
  readonly accessKey: string
}

/**
 * What every resolver receives as its third argument. Built once per GraphQL operation, after authentication: a resolver
 * never sees an unauthenticated request, so `session` is not optional.
 */
export interface RequestContext {
  readonly session: AuthSession
  readonly db: Kysely<Database>
  readonly redis: AppRedis
  readonly keys: Keyspace
  readonly masterKeyRing: MasterKeyRing
  readonly now: () => number
}
