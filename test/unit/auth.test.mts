import { ADMIN_ID } from '@axiumine/qpanel-common/db/schema'
import { describe, expect, it } from 'vitest'

import { authenticate } from '../../src/auth/authenticate.mts'
import { parseBearer } from '../../src/auth/bearer.mts'
import { createAuthMiddleware } from '../../src/auth/middleware.mts'
import { AppError } from '../../src/errors/appError.mts'
import { createFakeRedis } from '../support/fakeRedis.mts'
import { KEYS, liveSession, OWN_FAMILY, TOKEN } from '../support/session.mts'
import { OTHER_SIGNER, sealed, TEST_SIGNER } from '../support/sessionKeys.mts'

const UUID = '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e'

describe('parseBearer', () => {
  it('returns the prefixed access token of a well-formed header', () => {
    expect(parseBearer(`Bearer access:${UUID}`)).toBe(`access:${UUID}`)
  })

  it.each([
    ['an empty header (no header at all)', ''],
    ['no scheme', `access:${UUID}`],
    ['a lower-case scheme', `bearer access:${UUID}`],
    ['another scheme', `Basic access:${UUID}`],
    ['two spaces', `Bearer  access:${UUID}`],
    ['a leading space', ` Bearer access:${UUID}`],
    ['a trailing space', `Bearer access:${UUID} `],
    ['a trailing newline', `Bearer access:${UUID}\n`],
    ['a refresh token', `Bearer refresh:${UUID}`],
    ['no token kind', `Bearer ${UUID}`],
    ['a wrong token kind', `Bearer Access:${UUID}`],
    ['an upper-case UUID', `Bearer access:${UUID.toUpperCase()}`],
    ['a non-hex character', `Bearer access:${UUID.replace('0b', 'zz')}`],
    ['a short first group', `Bearer access:${UUID.slice(1)}`],
    ['a long first group', `Bearer access:0${UUID}`],
    ['a short second group', `Bearer access:${UUID.replace('4f5a', '4f5')}`],
    ['a long second group', `Bearer access:${UUID.replace('4f5a', '4f5ab')}`],
    ['a short third group', `Bearer access:${UUID.replace('4b6c', '4b6')}`],
    ['a long third group', `Bearer access:${UUID.replace('4b6c', '4b6cd')}`],
    ['a short fourth group', `Bearer access:${UUID.replace('8d7e', '8d7')}`],
    ['a long fourth group', `Bearer access:${UUID.replace('8d7e', '8d7ef')}`],
    ['a short last group', `Bearer access:${UUID.slice(0, -1)}`],
    ['a long last group', `Bearer access:${UUID}0`],
    ['no dashes', `Bearer access:${UUID.replaceAll('-', '')}`],
    ['text before the header', `x Bearer access:${UUID}`],
    ['two tokens', `Bearer access:${UUID} access:${UUID}`]
  ])('refuses %s', (_label, header) => {
    expect(parseBearer(header)).toBeUndefined()
  })
})

describe('authenticate', () => {
  it('returns the session behind a live access token: the admin id, the claims and the key it lives under', async () => {
    const redis = createFakeRedis(liveSession(1800))

    await expect(authenticate(redis, KEYS, `Bearer ${TOKEN}`)).resolves.toEqual({
      adminId: ADMIN_ID,
      claims: { email: 'admin@example.test' },
      accessKey: KEYS.session(TOKEN)
    })
  })

  it('keeps the family id the login wrote beside the admin id among the claims, so a later change can read it', async () => {
    const redis = createFakeRedis(
      liveSession(1800, { adminId: ADMIN_ID, email: 'admin@example.test', familyId: '5b2e6c1a-0f6d-4d27-9a49-3c8a5f4f6b10' })
    )

    await expect(authenticate(redis, KEYS, `Bearer ${TOKEN}`)).resolves.toMatchObject({
      adminId: ADMIN_ID,
      claims: { email: 'admin@example.test', familyId: '5b2e6c1a-0f6d-4d27-9a49-3c8a5f4f6b10' }
    })
  })

  it('reads exactly one key, the keyspace key of the token, and never the raw token', async () => {
    const redis = createFakeRedis(liveSession(1800))

    await authenticate(redis, KEYS, `Bearer ${TOKEN}`)

    expect(redis.calls).toEqual([`hGetAll ${KEYS.session(TOKEN)}`])
    expect(redis.calls.join(' ')).not.toContain(TOKEN)
    expect(KEYS.session(TOKEN)).not.toContain(TOKEN)
  })

  it('answers UNAUTHENTICATED without touching Redis when the header is missing or malformed', async () => {
    const redis = createFakeRedis(liveSession(1800))

    for (const header of ['', 'Bearer nonsense', `Bearer refresh:${TOKEN.slice(7)}`]) {
      await expect(authenticate(redis, KEYS, header)).rejects.toEqual(new AppError('UNAUTHENTICATED'))
    }

    expect(redis.calls).toEqual([])
  })

  it('answers UNAUTHENTICATED when no live session backs the token (expired, revoked, unknown)', async () => {
    const redis = createFakeRedis({})

    await expect(authenticate(redis, KEYS, `Bearer ${TOKEN}`)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
  })

  it('answers UNAUTHENTICATED for a hash that holds no admin id', async () => {
    const redis = createFakeRedis(liveSession(1800, { email: 'admin@example.test' }))

    await expect(authenticate(redis, KEYS, `Bearer ${TOKEN}`)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
  })

  it('answers FORBIDDEN for a session that is not the admin: there is one tier, so any other id is out', async () => {
    for (const adminId of ['2', '0', '01', '1 ', '-1']) {
      const redis = createFakeRedis(liveSession(1800, { adminId }))

      await expect(authenticate(redis, KEYS, `Bearer ${TOKEN}`)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    }
  })

  it('lets a Redis failure through as it is: the error handler masks it, and the request is refused (fail closed)', async () => {
    const redis = createFakeRedis({ failReads: true })

    await expect(authenticate(redis, KEYS, `Bearer ${TOKEN}`)).rejects.toThrow('redis is down')
  })
})

// ADR-053: a session is a Redis hash, and whoever can write Redis could write one. A hash counts only with the signature of the key
// that writes sessions, for its own Redis key and its own fields. This service holds the public half and checks; it cannot sign.
describe('authenticate and the signature of the session hash', () => {
  const key = KEYS.session(TOKEN)
  const fields = { adminId: ADMIN_ID, email: 'admin@example.test', familyId: OWN_FAMILY }
  const signed = sealed(key, fields)
  const withoutEmail = Object.fromEntries(Object.entries(signed).filter(([name]) => name !== 'email'))

  it('opens a hash that was sealed for its key, and answers its fields without the signature', async () => {
    const redis = createFakeRedis({ hashes: { [key]: signed } })

    await expect(authenticate(redis, KEYS, `Bearer ${TOKEN}`)).resolves.toStrictEqual({
      adminId: ADMIN_ID,
      claims: { email: 'admin@example.test', familyId: OWN_FAMILY },
      accessKey: key
    })
  })

  it.each([
    ['no signature at all', fields],
    ['an empty signature', { ...fields, sig: '' }],
    ['a signature of another key', OTHER_SIGNER.seal(key, fields)],
    ['a signature made for another Redis key', sealed(KEYS.session('access:6f1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e'), fields)],
    ['a field added after it was signed', { ...signed, role: 'admin' }],
    ['a field removed after it was signed', withoutEmail],
    ['a field changed after it was signed', { ...signed, email: 'someone@example.test' }],
    ['an admin id changed after it was signed', { ...signed, adminId: '2' }],
    ['a signature in capitals', { ...signed, sig: (signed['sig'] ?? '').toUpperCase() }],
    ['a signature cut short', { ...signed, sig: (signed['sig'] ?? '').slice(0, -2) }]
  ])('answers UNAUTHENTICATED for a hash with %s: it is no session, not even a refused one', async (_label, hash) => {
    const redis = createFakeRedis({ hashes: { [key]: hash } })

    await expect(authenticate(redis, KEYS, `Bearer ${TOKEN}`)).rejects.toEqual(new AppError('UNAUTHENTICATED'))
    expect(redis.calls).toStrictEqual([`hGetAll ${key}`])
  })

  it('answers UNAUTHENTICATED, and not FORBIDDEN, for an unsigned hash that names another admin: nothing in it is believed', async () => {
    const redis = createFakeRedis({ hashes: { [key]: { adminId: '2', email: 'admin@example.test' } } })

    await expect(authenticate(redis, KEYS, `Bearer ${TOKEN}`)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
  })

  it('reads with the key it is given: a keyspace that holds another public key refuses what this one accepts', async () => {
    const redis = createFakeRedis({ hashes: { [key]: OTHER_SIGNER.seal(key, fields) } })
    const otherKeys = { ...KEYS, sessions: OTHER_SIGNER }

    await expect(authenticate(redis, otherKeys, `Bearer ${TOKEN}`)).resolves.toMatchObject({ adminId: ADMIN_ID })
    await expect(authenticate(redis, KEYS, `Bearer ${TOKEN}`)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
  })

  it('is read with a verifier that cannot write a session: the keyspace of the service has no way to seal', () => {
    expect('seal' in KEYS.sessions).toBe(false)
    expect('seal' in TEST_SIGNER).toBe(true)
  })
})

describe('createAuthMiddleware', () => {
  it('stores the session on ctx.state and calls next', async () => {
    const redis = createFakeRedis(liveSession(1800))
    const middleware = createAuthMiddleware({ redis, keys: KEYS })
    const ctx = {
      state: {} as Record<string, unknown>,
      get: (name: string) => (name === 'authorization' ? `Bearer ${TOKEN}` : '')
    }
    let nextCalled = false

    await middleware(ctx as never, () => {
      nextCalled = true
      return Promise.resolve()
    })

    expect(ctx.state['session']).toEqual({
      adminId: ADMIN_ID,
      claims: { email: 'admin@example.test' },
      accessKey: KEYS.session(TOKEN)
    })
    expect(nextCalled).toBe(true)
  })

  it('throws and never calls next when the request is not authenticated', async () => {
    const middleware = createAuthMiddleware({ redis: createFakeRedis({}), keys: KEYS })
    const ctx = { state: {} as Record<string, unknown>, get: () => '' }
    let nextCalled = false

    await expect(
      middleware(ctx as never, () => {
        nextCalled = true
        return Promise.resolve()
      })
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })

    expect(nextCalled).toBe(false)
    expect(ctx.state).toEqual({})
  })
})
