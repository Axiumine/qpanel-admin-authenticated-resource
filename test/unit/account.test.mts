import { afterEach, describe, expect, it } from 'vitest'

import { changePassword } from '../../src/modules/account/changePassword.mts'
import { readEmailClaim } from '../../src/modules/account/claims.mts'
import { confirmPassword } from '../../src/modules/account/confirmPassword.mts'
import { requestEmailChange } from '../../src/modules/account/requestEmailChange.mts'
import { readMe, resolvers } from '../../src/modules/account/resolvers.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import { liveSession, TOKEN } from '../support/session.mts'

let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

async function start(config: Parameters<typeof startTestApp>[0] = {}): Promise<TestApp> {
  running = await startTestApp(config)

  return running
}

const session = (claims: Record<string, string>) => ({ adminId: '1', claims, accessKey: 'made-up-key' })

describe('readEmailClaim', () => {
  it('answers the email the access hash carries', () => {
    expect(readEmailClaim(session({ email: 'admin@example.test', familyId: 'made-up-family' }))).toBe('admin@example.test')
  })

  it.each([
    ['no email at all', {}],
    ['an empty email', { email: '' }],
    ['other claims only', { familyId: 'made-up-family' }]
  ])('answers UNAUTHENTICATED for %s: the session cannot be vouched for, a refresh writes the claim back', (_label, claims) => {
    expect(() => readEmailClaim(session(claims))).toThrow(expect.objectContaining({ code: 'UNAUTHENTICATED' }))
  })
})

describe('Query.me', () => {
  it('is wired to readMe', () => {
    expect(resolvers).toEqual({ Query: { me: readMe }, Mutation: { changePassword, confirmPassword, requestEmailChange } })
  })

  it('answers the email of the session, over HTTP, with no database read and one Redis read, the access hash', async () => {
    const app = await start({ redis: liveSession(1800, { adminId: '1', email: 'someone@example.test' }) })
    const response = await app.post({ query: '{ me { email } }' })

    expect(response.status).toBe(200)
    expect(response.json()).toEqual({ data: { me: { email: 'someone@example.test' } } })
    expect(app.fakeDb.statements).toEqual([])
    expect(app.redis.calls).toHaveLength(1)
    expect(app.redis.calls[0]).toMatch(/^hGetAll /u)
  })

  it('answers UNAUTHENTICATED in the errors array when the hash holds no email', async () => {
    const app = await start({ redis: liveSession(1800, { adminId: '1' }) })
    const response = await app.post({ query: '{ me { email } }' })

    expect(response.json()).toEqual({
      data: null,
      errors: [{ message: 'Authentication required', extensions: { code: 'UNAUTHENTICATED' } }]
    })
    expect(app.reported).toEqual([])
  })

  it('needs the access token like every operation', async () => {
    const app = await start()
    const response = await app.post(
      { query: '{ me { email } }' },
      { authorization: `Bearer ${TOKEN.replace('access:', 'refresh:')}` }
    )

    expect(response.status).toBe(498)
  })
})
