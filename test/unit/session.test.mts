import { ADMIN_ID } from '@axiumine/qpanel-common/db/schema'
import { describe, expect, it } from 'vitest'

import type { RequestContext } from '../../src/context.mts'
import { buildContext } from '../../src/http/graphqlRoute.mts'
import { createPasswordHasher } from '../../src/modules/account/passwords.mts'
import { readSession, resolvers } from '../../src/modules/session/resolvers.mts'
import { createFakeDb } from '../support/fakeDb.mts'
import { createFakeRedis } from '../support/fakeRedis.mts'
import { KEYS, NOW, TOKEN } from '../support/session.mts'

const ACCESS_KEY = KEYS.session(TOKEN)

function context(ttl: number | undefined): RequestContext {
  return {
    session: { adminId: ADMIN_ID, claims: {}, accessKey: ACCESS_KEY },
    db: createFakeDb().db,
    redis: createFakeRedis(ttl === undefined ? {} : { ttls: { [ACCESS_KEY]: ttl } }),
    keys: KEYS,
    masterKeyRing: { current: 1, keys: new Map() },
    now: () => NOW,
    passwords: createPasswordHasher(4),
    mail: undefined,
    geocode: () => Promise.resolve([]),
    client: { ip: null, userAgent: null },
    report: () => undefined
  }
}

describe('Query.session', () => {
  it('is wired to readSession', () => {
    expect(resolvers).toEqual({ Query: { session: readSession } })
  })

  it('answers now plus the remaining TTL, as an ISO timestamp', async () => {
    await expect(readSession(undefined, undefined, context(90))).resolves.toEqual({ expiresAt: '2026-11-27T12:01:30.000Z' })
  })

  it('answers now when the TTL is 0: the token is in its last second, not gone', async () => {
    await expect(readSession(undefined, undefined, context(0))).resolves.toEqual({ expiresAt: new Date(NOW).toISOString() })
  })

  it.each([[-1], [-2]])(
    'answers UNAUTHENTICATED for a TTL of %d (no key, or no expiry): the session cannot be vouched for',
    async (ttl) => {
      await expect(readSession(undefined, undefined, context(ttl))).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    }
  )

  it('answers UNAUTHENTICATED when the key is gone', async () => {
    await expect(readSession(undefined, undefined, context(undefined))).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
  })

  it('reads one key, the access key of the session, and nothing in the database', async () => {
    const ctx = context(60)

    await readSession(undefined, undefined, ctx)

    expect((ctx.redis as ReturnType<typeof createFakeRedis>).calls).toEqual([`ttl ${ACCESS_KEY}`])
  })
})

describe('buildContext', () => {
  const deps = {
    redis: createFakeRedis(),
    db: createFakeDb().db,
    keys: KEYS,
    masterKeyRing: { current: 1, keys: new Map() },
    now: () => NOW,
    passwords: createPasswordHasher(4),
    mail: undefined,
    geocode: () => Promise.resolve([]),
    report: () => undefined
  }
  const client = { ip: '192.0.2.7', userAgent: 'curl/8.0' }

  it('carries the session, the caller and what the service holds', () => {
    const session = { adminId: ADMIN_ID, claims: { email: 'a@example.test' }, accessKey: ACCESS_KEY }
    const built = buildContext(deps, { session }, client)

    expect(built).toEqual({
      session,
      db: deps.db,
      redis: deps.redis,
      keys: deps.keys,
      masterKeyRing: deps.masterKeyRing,
      now: deps.now,
      passwords: deps.passwords,
      mail: deps.mail,
      geocode: deps.geocode,
      client,
      report: deps.report
    })
    expect(Object.keys(built).sort()).toEqual([
      'client',
      'db',
      'geocode',
      'keys',
      'mail',
      'masterKeyRing',
      'now',
      'passwords',
      'redis',
      'report',
      'session'
    ])
  })

  it('refuses to build a context for a request that was never authenticated', () => {
    expect(() => buildContext(deps, {}, client)).toThrow(expect.objectContaining({ code: 'UNAUTHENTICATED' }) as Error)
  })
})
