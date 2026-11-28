import { ADMIN_ID } from '@thedoctorweb_agency/qpanel-common/db/schema'
import { describe, expect, it } from 'vitest'

import type { RequestContext } from '../../src/context.mts'
import { buildContext } from '../../src/http/graphqlRoute.mts'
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
    now: () => NOW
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
    report: () => undefined
  }

  it('carries the session and what the service holds, and not the reporter', () => {
    const session = { adminId: ADMIN_ID, claims: { email: 'a@example.test' }, accessKey: ACCESS_KEY }
    const built = buildContext(deps, { session })

    expect(built).toEqual({
      session,
      db: deps.db,
      redis: deps.redis,
      keys: deps.keys,
      masterKeyRing: deps.masterKeyRing,
      now: deps.now
    })
    expect(Object.keys(built).sort()).toEqual(['db', 'keys', 'masterKeyRing', 'now', 'redis', 'session'])
  })

  it('refuses to build a context for a request that was never authenticated', () => {
    expect(() => buildContext(deps, {})).toThrow(expect.objectContaining({ code: 'UNAUTHENTICATED' }) as Error)
  })
})
