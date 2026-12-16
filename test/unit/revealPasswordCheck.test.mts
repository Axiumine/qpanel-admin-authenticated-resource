import { randomBytes } from 'node:crypto'

import type { MasterKeyRing } from '@axiumine/qpanel-common/encryption/masterKeyRing'
import * as SecretCipher from '@axiumine/qpanel-common/encryption/secretCipher'
import { PASSWORD_CHECK_SECONDS } from '@axiumine/qpanel-common/session/passwordCheck'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { ERROR_DEFINITIONS } from '../../src/errors/codes.mts'
import { createPasswordHasher } from '../../src/modules/account/passwords.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import type { FakeRedisOptions } from '../support/fakeRedis.mts'
import {
  KEYS,
  liveSession,
  mergeRedis,
  OTHER_FAMILY,
  OWN_FAMILY,
  PASSWORD_CHECK_MS,
  passwordChecked,
  passwordCheckKey,
  TOKEN
} from '../support/session.mts'

/**
 * `revealSecret` hands out a stored credential, so a session alone is not enough for it: the password must have been typed in the same
 * login within the last ten minutes (Phase 21). Every refusal here must happen before the row is read, so that nothing is decrypted: the
 * one call of `decryptSecret` of the service is watched, and it still decrypts for real when it is let through.
 */
const cipher = vi.hoisted(() => ({ decrypt: vi.fn() }))

vi.mock('@axiumine/qpanel-common/encryption/secretCipher', async (importOriginal) => {
  const actual = await importOriginal<typeof SecretCipher>()

  cipher.decrypt.mockImplementation(actual.decryptSecret)

  return { ...actual, decryptSecret: cipher.decrypt }
})

const RING: MasterKeyRing = { current: 1, keys: new Map([[1, randomBytes(32)]]) }
/** An obviously made-up password: every test that asserts what is NOT in an answer looks for exactly this text. */
const FAKE = 'an-obviously-made-up-password-1'
const CURRENT = 'Current-Passw0rd!'
const SECRET = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003'
const EMAIL = 'admin@example.test'
const USER_AGENT = 'qpanel-test/reveal-password-check'
const REVEAL = 'mutation ($id: ID!) { revealSecret(id: $id) }'
const CONFIRM = 'mutation ($password: String!) { confirmPassword(password: $password) }'
const SELECT_SECRET = 'select * from "qpanel"."secret" where "id" = $1'
const LIMIT_KEY = KEYS.rateLimit('reveal', OWN_FAMILY)
const REQUIRED = {
  data: null,
  errors: [{ message: ERROR_DEFINITIONS.PASSWORD_REQUIRED.message, extensions: { code: 'PASSWORD_REQUIRED' } }]
}

const hasher = createPasswordHasher(4)
let storedHash = ''

beforeAll(async () => {
  storedHash = await hasher.hash(CURRENT)
})

beforeEach(() => {
  cipher.decrypt.mockClear()
})

let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

/** The row of a secret as PostgreSQL answers it, made with the cipher itself. */
function secretRow(): Record<string, unknown> {
  const sealed = SecretCipher.encryptSecret(RING, {
    id: SECRET,
    purpose: 'db_account.password' as SecretCipher.SecretPurpose,
    plaintext: FAKE
  })

  return {
    id: SECRET,
    purpose: 'db_account.password',
    ciphertext: sealed.ciphertext,
    iv: sealed.iv,
    auth_tag: sealed.authTag,
    wrapped_dek: sealed.wrappedDek,
    key_version: sealed.keyVersion,
    rotated_at: null,
    created_at: new Date('2026-11-28T10:00:00.000Z'),
    updated_at: new Date('2026-11-28T10:00:00.000Z')
  }
}

/**
 * The service over fakes. `family` is the login of the caller (`null`: an access hash with no family); `redis` is what else Redis
 * holds, which is where a password check, a spent allowance or nothing at all is put.
 */
async function start(config: { family?: string | null; redis?: FakeRedisOptions } = {}): Promise<TestApp> {
  const family = config.family === undefined ? OWN_FAMILY : config.family
  const claims = family === null ? { adminId: '1', email: EMAIL } : { adminId: '1', email: EMAIL, familyId: family }

  running = await startTestApp({
    masterKeyRing: RING,
    redis: mergeRedis(liveSession(1800, claims), config.redis ?? {}),
    db: {
      rows: (sql) => {
        if (sql === SELECT_SECRET) return [secretRow()]
        if (sql.startsWith('select "password_hash"')) {
          return [{ password_hash: storedHash, email: EMAIL, password_changed_at: new Date(0), updated_at: new Date(0) }]
        }

        return []
      }
    }
  })

  return running
}

const reveal = (app: TestApp) => app.post({ query: REVEAL, variables: { id: SECRET } }, { 'user-agent': USER_AGENT })
const confirm = (app: TestApp, password: string) =>
  app.post({ query: CONFIRM, variables: { password } }, { 'user-agent': USER_AGENT })

const errorCodes = (response: { json: () => unknown }) =>
  ((response.json() as { errors?: { extensions: { code: string } }[] }).errors ?? []).map((error) => error.extensions.code)

/** The refusal, and the proof that nothing was read: no statement, no decryption, no audit row, no plaintext, nothing reported. */
function expectRefusedUnread(app: TestApp, response: { json: () => unknown; text: string }) {
  expect(response.json()).toStrictEqual(REQUIRED)
  expect(app.fakeDb.statements).toStrictEqual([])
  expect(cipher.decrypt).not.toHaveBeenCalled()
  expect(response.text).not.toContain(FAKE)
  expect(app.reported).toStrictEqual([])
}

describe('revealSecret and the password typed lately', () => {
  it('answers PASSWORD_REQUIRED for a login that never typed the password, and reads, decrypts and audits nothing', async () => {
    const app = await start()
    const response = await reveal(app)

    expectRefusedUnread(app, response)
    expect(ERROR_DEFINITIONS.PASSWORD_REQUIRED).toStrictEqual({ status: 403, message: 'Password required' })
  })

  it('asks for the stamp of the login of the caller after the limiter, and for nothing else', async () => {
    const app = await start()

    await reveal(app)

    expect(app.redis.calls).toStrictEqual([
      `hGetAll ${KEYS.session(TOKEN)}`,
      `incr ${LIMIT_KEY}`,
      `expire ${LIMIT_KEY}`,
      `hGet ${passwordCheckKey(OWN_FAMILY)} at`
    ])
  })

  it.each([
    ['a stamp of another login', passwordChecked(OTHER_FAMILY)],
    ['a stamp of the admin id, which is no login', passwordChecked('1')],
    ['a stamp one second past the window', passwordChecked(OWN_FAMILY, PASSWORD_CHECK_MS + 1000)],
    ['a stamp from the future', passwordChecked(OWN_FAMILY, -1000)],
    ['a stamp that is no whole number', { hashes: { [passwordCheckKey(OWN_FAMILY)]: { at: 'yesterday' } } }],
    [
      'a stamp with a fraction',
      { hashes: { [passwordCheckKey(OWN_FAMILY)]: { at: `${String(Date.UTC(2026, 10, 27, 12))}.5` } } }
    ],
    ['a stamp with no time in it', { hashes: { [passwordCheckKey(OWN_FAMILY)]: { other: '1' } } }]
  ])('answers PASSWORD_REQUIRED for %s, and reads nothing', async (_label, redis) => {
    const app = await start({ redis })

    expectRefusedUnread(app, await reveal(app))
  })

  // The service's own clock (`now`, a fixed day in 2026), not the machine's: a stamp made relative to the real time would be refused.
  it.each([
    ['just typed', 0],
    ['a second ago', 1000],
    ['a second before the window ends', PASSWORD_CHECK_MS - 1000],
    ['exactly at the end of the window', PASSWORD_CHECK_MS]
  ])('reveals, decrypting once and auditing once, for a password typed %s', async (_label, age) => {
    const app = await start({ redis: passwordChecked(OWN_FAMILY, age) })
    const response = await reveal(app)

    expect(PASSWORD_CHECK_SECONDS * 1000).toBe(PASSWORD_CHECK_MS)
    expect(response.json()).toStrictEqual({ data: { revealSecret: FAKE } })
    expect(cipher.decrypt).toHaveBeenCalledTimes(1)
    expect(app.fakeDb.queries.map((query) => query.parameters[0])).toStrictEqual([SECRET, 'secret_revealed'])
  })

  it('answers PASSWORD_REQUIRED for an access hash with no login family, whatever a stamp under the admin id says', async () => {
    const app = await start({ family: null, redis: passwordChecked('1') })

    expectRefusedUnread(app, await reveal(app))
    expect(app.redis.calls.some((call) => call.includes('pwcheck'))).toBe(false)
    // the limiter counts it under the admin, the only identity the session has
    expect(app.redis.calls).toContain(`incr ${KEYS.rateLimit('reveal', '1')}`)
  })

  it('counts a refused call against the allowance of the login, so a thief cannot ask for free', async () => {
    const app = await start()

    await reveal(app)
    await reveal(app)

    expect(app.redis.calls.filter((call) => call.startsWith('incr '))).toStrictEqual([`incr ${LIMIT_KEY}`, `incr ${LIMIT_KEY}`])
  })

  it('answers RATE_LIMITED, and not PASSWORD_REQUIRED, once the allowance is spent, without a look at the stamp', async () => {
    const app = await start({ redis: { counters: { [LIMIT_KEY]: 30 } } })
    const response = await reveal(app)

    expect(errorCodes(response)).toStrictEqual(['RATE_LIMITED'])
    expect(app.redis.calls.some((call) => call.includes('pwcheck'))).toBe(false)
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it('works again after confirmPassword, for the login that typed the password and for no other', async () => {
    const app = await start()

    expectRefusedUnread(app, await reveal(app))
    expect((await confirm(app, CURRENT)).json()).toStrictEqual({ data: { confirmPassword: true } })
    expect((await reveal(app)).json()).toStrictEqual({ data: { revealSecret: FAKE } })
    expect(cipher.decrypt).toHaveBeenCalledTimes(1)
    expect(app.redis.hash(passwordCheckKey(OWN_FAMILY))).toStrictEqual({ at: String(Date.UTC(2026, 10, 27, 12)) })
    expect(app.redis.hash(passwordCheckKey(OTHER_FAMILY))).toBeUndefined()
  })

  it('stays refused after a wrong password was sent to confirmPassword', async () => {
    const app = await start()

    expect(errorCodes(await confirm(app, 'Another-Passw0rd!'))).toStrictEqual(['INVALID_PASSWORD'])

    // the refused password was audited: that statement is not the reveal's, and the reveal adds none
    const sent = app.fakeDb.statements.length
    const response = await reveal(app)

    expect(response.json()).toStrictEqual(REQUIRED)
    expect(app.fakeDb.statements).toHaveLength(sent)
    expect(cipher.decrypt).not.toHaveBeenCalled()
  })
})
