import { ADMIN_ID } from '@axiumine/qpanel-common/db/schema'
import { createKeyspace, type Keyspace } from '@axiumine/qpanel-common/session/keyspace'

import type { FakeRedisOptions } from './fakeRedis.mts'
import { sealed, TEST_VERIFIER } from './sessionKeys.mts'

export const PREFIX = 'qpanel_dev:test:unit:'
/** The keyspace the service is given: it reads sessions with the public key and cannot write one (ADR-053). */
export const KEYS: Keyspace = createKeyspace(PREFIX, TEST_VERIFIER)
export const NOW = Date.UTC(2026, 10, 27, 12, 0, 0)

/** A made-up access token in the shape the login service mints. */
export const TOKEN = 'access:0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e'

/** What a live admin session looks like in Redis, with `ttl` seconds left: sealed, as the login service writes it. */
export function liveSession(
  ttl: number,
  hash: Record<string, string> = { adminId: ADMIN_ID, email: 'admin@example.test' },
  keys: Pick<Keyspace, 'session'> = KEYS
): FakeRedisOptions {
  const key = keys.session(TOKEN)

  return { hashes: { [key]: sealed(key, hash) }, ttls: { [key]: ttl } }
}

/** The login family of the caller in `twoLogins`: the one `changePassword` spares. */
export const OWN_FAMILY = 'made-up-family-of-the-caller'
export const OTHER_FAMILY = 'made-up-family-of-another-device'

/** How long a typed password counts (`PASSWORD_CHECK_SECONDS` of qpanel-common), in milliseconds. */
export const PASSWORD_CHECK_MS = 600_000

/** The hash that says when the password was last typed in a login: `<prefix>pwcheck:<familyId>`. Not sealed, and has no `sig`. */
export const passwordCheckKey = (familyId: string): string => KEYS.passwordCheck(familyId)

/** A stamp of the password check, as `confirmPassword` or a login leaves it, `ageMs` before `NOW`. */
export function passwordChecked(familyId: string, ageMs = 0): FakeRedisOptions {
  return { hashes: { [passwordCheckKey(familyId)]: { at: String(NOW - ageMs) } } }
}

/** Several fake Redis setups as one: the hashes, TTLs and counters of each, the later one winning a key. */
export function mergeRedis(...parts: readonly FakeRedisOptions[]): FakeRedisOptions {
  return {
    ...Object.assign({}, ...parts),
    hashes: Object.assign({}, ...parts.map((part) => part.hashes)),
    ttls: Object.assign({}, ...parts.map((part) => part.ttls)),
    counters: Object.assign({}, ...parts.map((part) => part.counters))
  }
}

/** The Redis keys `twoLogins` writes, so a test can look at what is left of each. */
export const LOGINS = {
  /** The caller's access hash: the one `TOKEN` names. */
  ownAccess: KEYS.session(TOKEN),
  ownRefresh: KEYS.sessionFromIndexField('made-up-field-of-the-caller'),
  otherAccess: KEYS.session('access:6f1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e'),
  otherRefresh: KEYS.sessionFromIndexField('made-up-field-of-another-device'),
  index: KEYS.sessionIndex('1')
}

/**
 * The admin signed in on two devices, as the login service leaves Redis: this request's login (`TOKEN`, family `OWN_FAMILY`, the
 * access hash `withFamily: false` leaves without a `familyId`, as qpanel-common 0.1.0 wrote it) and another device's, each with its
 * refresh hash and its field in the account's session index.
 */
export function twoLogins(options: { withFamily?: boolean } = {}): FakeRedisOptions {
  const claims = { adminId: '1', email: 'admin@example.test' }

  // Every session hash is sealed for its key, as the services that write one leave it; the index is not a session and has no signature.
  return {
    hashes: {
      [LOGINS.ownAccess]: sealed(LOGINS.ownAccess, options.withFamily === false ? claims : { ...claims, familyId: OWN_FAMILY }),
      [LOGINS.ownRefresh]: sealed(LOGINS.ownRefresh, { adminId: '1', familyId: OWN_FAMILY, accessKey: LOGINS.ownAccess }),
      [LOGINS.otherAccess]: sealed(LOGINS.otherAccess, { ...claims, familyId: OTHER_FAMILY }),
      [LOGINS.otherRefresh]: sealed(LOGINS.otherRefresh, {
        adminId: '1',
        familyId: OTHER_FAMILY,
        accessKey: LOGINS.otherAccess
      }),
      [LOGINS.index]: { 'made-up-field-of-the-caller': '1', 'made-up-field-of-another-device': '1' }
    },
    ttls: { [LOGINS.ownAccess]: 1800 }
  }
}
