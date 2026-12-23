import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { MasterKeyRing } from '@axiumine/qpanel-common/encryption/masterKeyRing'
import type { ClientInfo } from '@axiumine/qpanel-common/http/client'
import type { Keyspace } from '@axiumine/qpanel-common/session/keyspace'
import type { SessionStore } from '@axiumine/qpanel-common/session/sessionData'
import type { Kysely } from 'kysely'

import type { ErrorReporter } from './errors/report.mts'
import type { Mailer } from './mail/mailer.mts'
import type { PasswordHasher } from './modules/account/passwords.mts'
import type { Geocode } from './modules/datacenter/geocoder.mts'

/**
 * The Redis commands this service uses, and no more. The real client is `@axiumine/koa-utils`' cluster client; a unit test
 * passes a stub with these members. `ping` is the health probe. The rest is what qpanel-common's session, revocation and
 * rate-limit helpers take. Never a multi-key command: on a cluster it fails with CROSSSLOT.
 */
export type AppRedis = Pick<SessionStore, 'hSet' | 'hGetAll' | 'hGet' | 'hKeys' | 'hDel' | 'del' | 'ttl' | 'incr' | 'expire'> & {
  ping(): Promise<unknown>
}

/** What the service holds for its whole life, built once at boot and shared by every request. */
export interface AppDeps {
  readonly redis: AppRedis
  /** PostgreSQL as the `qpanel_<env>_app` role (data access, no DDL). */
  readonly db: Kysely<Database>
  /** The keys of the session keyspace under `REDIS_KEY`. Every Redis key of this service comes from it. */
  readonly keys: Keyspace
  /**
   * The master key ring, read once at boot from `QPANEL_MASTER_KEY_PATH`: a service that cannot read it never starts. Only
   * `src/modules/secret/` and the account module's password writes use it.
   */
  readonly masterKeyRing: MasterKeyRing
  /** The clock, in epoch milliseconds. Injected so nothing in a resolver reads the global one. */
  readonly now: () => number
  /** Hashes the admin's new password and checks the current one: bcrypt at 14 rounds in production, a cheap cost in the tests. */
  readonly passwords: PasswordHasher
  /** The mails of an email change, or `undefined` when mail is not set up (`requestEmailChange` then answers `MAIL_UNAVAILABLE`). */
  readonly mail: Mailer | undefined
  /** Finds places on OpenStreetMap, for a datacenter's GEO Region. */
  readonly geocode: Geocode
  readonly report: ErrorReporter
}

/** The authenticated admin session of one request. Holds no token: only the key its access hash lives under. */
export interface AuthSession {
  readonly adminId: string
  /**
   * Everything the access hash holds besides `adminId`: what the login service chose to carry (the email, today) and the
   * `familyId` qpanel-common writes beside it.
   */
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
  readonly passwords: PasswordHasher
  readonly mail: Mailer | undefined
  readonly geocode: Geocode
  /** Who is calling: the address (`ctx.ip`) and the `User-Agent`, as the audit trail keeps them. */
  readonly client: ClientInfo
  /** For a failure the answer does not carry. */
  readonly report: ErrorReporter
}
