import { ADMIN_ID } from '@thedoctorweb_agency/qpanel-common/db/schema'
import { createKeyspace, type Keyspace } from '@thedoctorweb_agency/qpanel-common/session/keyspace'

import type { FakeRedisOptions } from './fakeRedis.mts'

export const PREFIX = 'qpanel_dev:test:unit:'
export const KEYS: Keyspace = createKeyspace(PREFIX)
export const NOW = Date.UTC(2026, 10, 27, 12, 0, 0)

/** A made-up access token in the shape the login service mints. */
export const TOKEN = 'access:0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e'

/** What a live admin session looks like in Redis, with `ttl` seconds left. */
export function liveSession(
  ttl: number,
  hash: Record<string, string> = { adminId: ADMIN_ID, email: 'admin@example.test' },
  keys: Keyspace = KEYS
): FakeRedisOptions {
  const key = keys.session(TOKEN)

  return { hashes: { [key]: hash }, ttls: { [key]: ttl } }
}
