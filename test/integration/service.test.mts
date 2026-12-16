import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { type LiveService, startLiveService } from '../support/service.mts'
import { OTHER_SIGNER } from '../support/sessionKeys.mts'

/**
 * The whole service, real: Koa and Apollo on a port, PostgreSQL as `qpanel_test_app`, the Redis cluster as `qpanel_dev`.
 * What the unit tests cannot show and these do: that the Redis cluster answers `PING` and `HGETALL`/`TTL` to the ACL of
 * `qpanel_dev` (no CROSSSLOT, no NOPERM), that the app role can run `SELECT 1`, and that a session written by qpanel-common's
 * own `createSession` is read back by the service's own authentication.
 */
let service: LiveService

beforeAll(async () => {
  service = await startLiveService()
})

afterAll(async () => {
  await service.stop()
})

function post(authorization: string | undefined, query: string) {
  return fetch(`${service.url}/admin-authenticated-resource`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(authorization === undefined ? {} : { authorization }) },
    body: JSON.stringify({ query })
  })
}

describe('Query.me against the real Redis', () => {
  it('answers the email the login service wrote into the access hash, without a database read', async () => {
    const { authorization } = await service.login()
    const response = await post(authorization, '{ me { email } }')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { me: { email: 'admin@example.test' } } })
  })
})

describe('GET /health', () => {
  it('answers ok: Redis answers PING and the app role answers SELECT 1', async () => {
    const response = await fetch(`${service.url}/health`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok', redis: true, postgres: true })
  })
})

describe('authentication against the real Redis', () => {
  it('answers the session query for a session written by qpanel-common, with an expiry inside the access token lifetime', async () => {
    const { authorization } = await service.login()
    const before = Date.now()
    const response = await post(authorization, '{ session { expiresAt } }')
    const body = (await response.json()) as { data: { session: { expiresAt: string } } }
    const remainingMs = Date.parse(body.data.session.expiresAt) - before

    expect(response.status).toBe(200)
    // the access token lives 30 to 90 minutes (qpanel-common `accessTokenTtlSeconds`), less the second the request took
    expect(remainingMs).toBeGreaterThan(29 * 60_000)
    expect(remainingMs).toBeLessThanOrEqual(90 * 60_000 + 1000)
  })

  it('answers 498 without a token, with a token nobody issued and with a refresh token', async () => {
    const { authorization } = await service.login()
    const refreshAsBearer = authorization.replace('access:', 'refresh:')

    for (const header of [undefined, 'Bearer access:00000000-0000-4000-8000-000000000000', refreshAsBearer]) {
      const response = await post(header, '{ session { expiresAt } }')

      expect(response.status).toBe(498)
      expect(await response.json()).toEqual({
        errors: [{ message: 'Authentication required', extensions: { code: 'UNAUTHENTICATED' } }]
      })
    }
  })

  it('answers 403 for a session that is not the admin', async () => {
    const { authorization } = await service.login('2')
    const response = await post(authorization, '{ session { expiresAt } }')

    expect(response.status).toBe(403)
  })

  it('answers 498 once the access session is gone (expired or revoked)', async () => {
    const { authorization, accessKey } = await service.login()

    expect((await post(authorization, '{ session { expiresAt } }')).status).toBe(200)
    await service.run.cluster.del(accessKey)
    expect((await post(authorization, '{ session { expiresAt } }')).status).toBe(498)
  })

  // ADR-053: whoever can write Redis (its password crosses the LAN) can write a hash. Only a hash signed with the key that the login and
  // refresh services hold, for its own key and its own fields, is a session; this service holds the public half and cannot make one.
  describe('a session hash that was not signed for its key', () => {
    const FIELDS = { adminId: '1', email: 'admin@example.test' }

    /** Plants `fields` under the key of a token of its own and asks for the session with that token. */
    async function askWith(fields: (key: string) => Record<string, string>) {
      const token = `access:${randomUUID()}`
      const key = service.keys.session(token)

      await service.run.cluster.hSet(key, fields(key))
      await service.run.cluster.expire(key, 600)

      return await post(`Bearer ${token}`, '{ session { expiresAt } }')
    }

    it.each([
      ['no signature', () => FIELDS],
      ['the signature of another key', (key: string) => OTHER_SIGNER.seal(key, FIELDS)]
    ])('answers 498 for a hash with %s, as for a token nobody issued', async (_label, fields) => {
      const response = await askWith(fields)

      expect(response.status).toBe(498)
      expect(await response.json()).toEqual({
        errors: [{ message: 'Authentication required', extensions: { code: 'UNAUTHENTICATED' } }]
      })
    })

    it('answers 498 for a real session copied to the key of another token', async () => {
      const { accessKey } = await service.login()
      const copy = await service.run.cluster.hGetAll(accessKey)

      expect((await askWith(() => copy)).status).toBe(498)
    })

    it('answers 498 for a real session that gained a field after it was signed, and 200 for it before', async () => {
      const { authorization, accessKey } = await service.login()

      expect((await post(authorization, '{ session { expiresAt } }')).status).toBe(200)
      await service.run.cluster.hSet(accessKey, { role: 'admin' })
      expect((await post(authorization, '{ session { expiresAt } }')).status).toBe(498)
    })
  })

  it('never reported an error of its own: every refusal above is an AppError, not a masked failure', () => {
    expect(service.reported).toEqual([])
  })
})
