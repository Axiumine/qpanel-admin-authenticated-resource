import { PASSWORD_CHECK_SECONDS } from '@axiumine/qpanel-common/session/passwordCheck'
import { RATE_LIMITS } from '@axiumine/qpanel-common/session/rateLimit'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import { ERROR_DEFINITIONS } from '../../src/errors/codes.mts'
import { createPasswordHasher } from '../../src/modules/account/passwords.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import type { FakeRedisOptions } from '../support/fakeRedis.mts'
import {
  KEYS,
  liveSession,
  mergeRedis,
  NOW,
  OTHER_FAMILY,
  OWN_FAMILY,
  passwordChecked,
  passwordCheckKey,
  TOKEN
} from '../support/session.mts'

/**
 * `Mutation.confirmPassword` over the real Koa and Apollo stack and fakes of the two datastores: the admin types the password again and
 * the login is stamped for ten minutes, which is what `revealSecret` looks for. The password is a made-up one, and none of these tests
 * lets it appear in an answer, a statement parameter or a reported error.
 */
const CURRENT = 'Current-Passw0rd!'
const WRONG = 'Another-Passw0rd!'
const EMAIL = 'admin@example.test'
const USER_AGENT = 'qpanel-test/confirm-password'
const CONFIRM = 'mutation ($password: String!) { confirmPassword(password: $password) }'
const SELECT = 'select "password_hash", "email", "password_changed_at", "updated_at" from "qpanel"."admin" where "id" = $1'
const AUDIT =
  'insert into "qpanel"."audit_event" ("action", "entity_type", "entity_id", "ip", "user_agent", "detail") values ($1, $2, $3, $4, $5, $6)'
const LIMIT_KEY = KEYS.rateLimit('password-confirm', OWN_FAMILY)
const INVALID = {
  data: null,
  errors: [{ message: ERROR_DEFINITIONS.INVALID_PASSWORD.message, extensions: { code: 'INVALID_PASSWORD' } }]
}

const hasher = createPasswordHasher(4)
let storedHash = ''

beforeAll(async () => {
  storedHash = await hasher.hash(CURRENT)
})

let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

/**
 * The service over fakes. `family` is the login of the caller (`null`: an access hash with no family). `admin: false` is a database with
 * no `admin` row. `redis` is what else Redis holds: an old stamp, a spent allowance.
 */
async function start(
  config: { family?: string | null; redis?: FakeRedisOptions; admin?: boolean; failsOn?: RegExp } = {}
): Promise<TestApp> {
  const family = config.family === undefined ? OWN_FAMILY : config.family
  const claims = family === null ? { adminId: '1', email: EMAIL } : { adminId: '1', email: EMAIL, familyId: family }

  running = await startTestApp({
    redis: mergeRedis(liveSession(1800, claims), config.redis ?? {}),
    db: {
      ...(config.failsOn === undefined ? {} : { failsOn: config.failsOn }),
      rows: (sql) =>
        sql.startsWith('select "password_hash"') && config.admin !== false
          ? [{ password_hash: storedHash, email: EMAIL, password_changed_at: new Date(0), updated_at: new Date(0) }]
          : []
    }
  })

  return running
}

const confirm = (app: TestApp, password: string) =>
  app.post({ query: CONFIRM, variables: { password } }, { 'user-agent': USER_AGENT })

const errorCodes = (response: { json: () => unknown }) =>
  ((response.json() as { errors?: { extensions: { code: string } }[] }).errors ?? []).map((error) => error.extensions.code)

/** Nothing was stamped: no command wrote under any `pwcheck` key, and no stamp exists for the caller's login. */
function expectNotStamped(app: TestApp) {
  expect(app.redis.calls.filter((call) => call.startsWith('hSet '))).toStrictEqual([])
  expect(app.redis.expiresIn(passwordCheckKey(OWN_FAMILY))).toBeUndefined()
}

describe('Mutation.confirmPassword with the right password', () => {
  it('answers true and stamps the login, under the time of the service, for ten minutes', async () => {
    const app = await start()
    const response = await confirm(app, CURRENT)

    expect(response.json()).toStrictEqual({ data: { confirmPassword: true } })
    expect(app.redis.hash(passwordCheckKey(OWN_FAMILY))).toStrictEqual({ at: String(NOW) })
    expect(app.redis.expiresIn(passwordCheckKey(OWN_FAMILY))).toBe(600)
    expect(PASSWORD_CHECK_SECONDS).toBe(600)
    expect(passwordCheckKey(OWN_FAMILY)).toBe(`${KEYS.prefix}pwcheck:${OWN_FAMILY}`)
  })

  it('counts, reads the access hash, then writes the stamp and its TTL, one command and one key each', async () => {
    const app = await start()

    await confirm(app, CURRENT)

    expect(app.redis.calls).toStrictEqual([
      `hGetAll ${KEYS.session(TOKEN)}`,
      `incr ${LIMIT_KEY}`,
      `expire ${LIMIT_KEY}`,
      `hSet ${passwordCheckKey(OWN_FAMILY)}`,
      `expire ${passwordCheckKey(OWN_FAMILY)}`
    ])
  })

  it('reads the admin row once and writes nothing to PostgreSQL: no audit row, no transaction', async () => {
    const app = await start()

    await confirm(app, CURRENT)

    expect(app.fakeDb.queries).toStrictEqual([{ sql: SELECT, parameters: [1] }])
    expect(app.fakeDb.transactions).toStrictEqual([])
  })

  it('stamps the login of the caller and no other, and leaves the sessions as they were', async () => {
    const app = await start({ redis: passwordChecked(OTHER_FAMILY, 1000) })

    await confirm(app, CURRENT)

    expect(app.redis.hash(passwordCheckKey(OTHER_FAMILY))).toStrictEqual({ at: String(NOW - 1000) })
    expect(app.redis.hash(passwordCheckKey('1'))).toBeUndefined()
    expect(app.redis.calls.some((call) => call.startsWith('del ') || call.startsWith('hDel '))).toBe(false)
  })

  it('moves an older stamp of the same login to now and gives it its ten minutes again', async () => {
    const app = await start({ redis: passwordChecked(OWN_FAMILY, 500_000) })

    await confirm(app, CURRENT)

    expect(app.redis.hash(passwordCheckKey(OWN_FAMILY))).toStrictEqual({ at: String(NOW) })
    expect(app.redis.expiresIn(passwordCheckKey(OWN_FAMILY))).toBe(600)
  })

  it('puts nothing of the right password in an answer, a statement, a Redis command or a report', async () => {
    const app = await start()
    const response = await confirm(app, CURRENT)

    expect(response.text).not.toContain(CURRENT)
    expect(JSON.stringify(app.fakeDb.queries)).not.toContain(CURRENT)
    expect(JSON.stringify(app.redis.calls)).not.toContain(CURRENT)
    expect(app.reported).toStrictEqual([])
  })
})

describe('Mutation.confirmPassword with a wrong password', () => {
  it('answers INVALID_PASSWORD, as a wrong current password does, and stamps nothing', async () => {
    const app = await start()
    const response = await confirm(app, WRONG)

    expect(response.json()).toStrictEqual(INVALID)
    expectNotStamped(app)
  })

  it('audits password_confirm_refused with the reason and not a trace of the password', async () => {
    const app = await start()

    await confirm(app, WRONG)

    expect(app.fakeDb.queries).toStrictEqual([
      { sql: SELECT, parameters: [1] },
      {
        sql: AUDIT,
        parameters: ['password_confirm_refused', 'admin', '1', '127.0.0.1', USER_AGENT, '{"reason":"wrong_password"}']
      }
    ])
    expect(JSON.stringify(app.fakeDb.queries)).not.toContain(WRONG)
    expect(JSON.stringify(app.fakeDb.queries)).not.toContain(CURRENT)
  })

  it('leaves an older stamp of the login as it was: a refused password neither extends nor ends it', async () => {
    const app = await start({ redis: passwordChecked(OWN_FAMILY, 100_000) })

    await confirm(app, WRONG)

    expect(app.redis.hash(passwordCheckKey(OWN_FAMILY))).toStrictEqual({ at: String(NOW - 100_000) })
    expect(app.redis.expiresIn(passwordCheckKey(OWN_FAMILY))).toBeUndefined()
  })

  it('is no oracle: the answer to a wrong password does not tell it from a wrong one of another length or case', async () => {
    const app = await start()
    const answers = [WRONG, '', ' ', CURRENT.toUpperCase(), `${CURRENT} `].map(
      async (password) => (await confirm(app, password)).text
    )

    expect(new Set(await Promise.all(answers)).size).toBe(1)
    expect(app.reported).toStrictEqual([])
  })

  it('answers UNAUTHENTICATED, audits nothing and stamps nothing, when the admin row is gone', async () => {
    const app = await start({ admin: false })
    const response = await confirm(app, CURRENT)

    expect(errorCodes(response)).toStrictEqual(['UNAUTHENTICATED'])
    expect(app.fakeDb.statements).toStrictEqual([SELECT])
    expectNotStamped(app)
  })

  it('answers a generic 500, stamps nothing and quotes nothing, when PostgreSQL fails', async () => {
    const app = await start({ failsOn: /"admin"/u })
    const response = await confirm(app, CURRENT)

    expect(errorCodes(response)).toStrictEqual(['INTERNAL_SERVER_ERROR'])
    expect(response.text).not.toContain(CURRENT)
    expect(response.text).not.toContain('postgres is down')
    expectNotStamped(app)
  })
})

describe('Mutation.confirmPassword and the limiter', () => {
  it('limits the attempts of a login to ten an hour, counted on their own bucket', () => {
    expect(RATE_LIMITS.passwordConfirm).toStrictEqual({ bucket: 'password-confirm', limit: 10, windowSeconds: 3600 })
  })

  it('lets the tenth attempt of the hour through', async () => {
    const app = await start({ redis: { counters: { [LIMIT_KEY]: RATE_LIMITS.passwordConfirm.limit - 1 } } })

    expect((await confirm(app, CURRENT)).json()).toStrictEqual({ data: { confirmPassword: true } })
  })

  it('answers RATE_LIMITED to the eleventh, before the row is read: no bcrypt, no audit row, no stamp', async () => {
    const app = await start({ redis: { counters: { [LIMIT_KEY]: RATE_LIMITS.passwordConfirm.limit } } })
    const response = await confirm(app, CURRENT)

    expect(errorCodes(response)).toStrictEqual(['RATE_LIMITED'])
    expect(app.fakeDb.statements).toStrictEqual([])
    expectNotStamped(app)
  })

  it('refuses the eleventh attempt in a row even when it is the right password, after ten wrong ones', async () => {
    const app = await start()

    for (let attempt = 0; attempt < RATE_LIMITS.passwordConfirm.limit; attempt += 1) {
      expect((await confirm(app, WRONG)).json()).toStrictEqual(INVALID)
    }

    expect(errorCodes(await confirm(app, CURRENT))).toStrictEqual(['RATE_LIMITED'])
    expectNotStamped(app)
    expect(app.fakeDb.queries.filter((query) => query.sql === AUDIT)).toHaveLength(RATE_LIMITS.passwordConfirm.limit)
  })

  it('counts the attempts of a login on their own: the admin as a whole and another login keep their allowance', async () => {
    const app = await start({
      redis: {
        counters: {
          [KEYS.rateLimit('password-confirm', '1')]: RATE_LIMITS.passwordConfirm.limit,
          [KEYS.rateLimit('password-confirm', OTHER_FAMILY)]: RATE_LIMITS.passwordConfirm.limit
        }
      }
    })

    expect((await confirm(app, CURRENT)).json()).toStrictEqual({ data: { confirmPassword: true } })
    expect(app.redis.calls.filter((call) => call.startsWith('incr '))).toStrictEqual([`incr ${LIMIT_KEY}`])
  })
})

describe('Mutation.confirmPassword with a session that has no login family', () => {
  it('answers UNAUTHENTICATED after counting the attempt under the admin, reads no row and stamps nothing', async () => {
    const app = await start({ family: null })
    const response = await confirm(app, CURRENT)

    expect(errorCodes(response)).toStrictEqual(['UNAUTHENTICATED'])
    expect(app.redis.calls).toContain(`incr ${KEYS.rateLimit('password-confirm', '1')}`)
    expect(app.fakeDb.statements).toStrictEqual([])
    expect(app.redis.calls.some((call) => call.startsWith('hSet '))).toBe(false)
  })

  it('counts it all the same: a session of the old kind cannot use this as a free guess', async () => {
    const app = await start({
      family: null,
      redis: { counters: { [KEYS.rateLimit('password-confirm', '1')]: RATE_LIMITS.passwordConfirm.limit } }
    })

    expect(errorCodes(await confirm(app, CURRENT))).toStrictEqual(['RATE_LIMITED'])
  })
})

describe('Mutation.confirmPassword without a session', () => {
  async function unauthenticated(headers: Record<string, string>, body: string) {
    const app = await start()
    const response = await app.post(body, headers)

    return { app, response }
  }

  const BODY = JSON.stringify({ query: CONFIRM, variables: { password: CURRENT } })

  it.each([
    ['no authorization header', { authorization: '' }],
    ['a token nobody issued', { authorization: 'Bearer access:00000000-0000-4000-8000-000000000000' }],
    ['a refresh token', { authorization: `Bearer refresh:${TOKEN.slice('access:'.length)}` }]
  ])('answers 498 for %s, and reads no row, stamps nothing and checks no password', async (_label, headers) => {
    const { app, response } = await unauthenticated(headers, BODY)

    expect(response.status).toBe(498)
    expect(response.json()).toStrictEqual({
      errors: [{ message: ERROR_DEFINITIONS.UNAUTHENTICATED.message, extensions: { code: 'UNAUTHENTICATED' } }]
    })
    expect(app.fakeDb.statements).toStrictEqual([])
    expect(app.redis.calls.some((call) => call.startsWith('incr ') || call.startsWith('hSet '))).toBe(false)
  })

  it('refuses before the body is read: a body that is not JSON is still answered 498', async () => {
    const { app, response } = await unauthenticated({ authorization: '' }, '{ not json at all')

    expect(response.status).toBe(498)
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it('refuses a session hash that no service signed, and the password is never looked at', async () => {
    // the hash is put without a signature, as someone who can write Redis but holds no signing key would write it
    const key = KEYS.session(TOKEN)
    const forged = { hashes: { [key]: { adminId: '1', email: EMAIL, familyId: OWN_FAMILY } } }

    const app = await startTestApp({ redis: forged, db: { rows: () => [{ password_hash: storedHash }] } })

    running = app

    const response = await confirm(app, CURRENT)

    expect(response.status).toBe(498)
    expect(app.fakeDb.statements).toStrictEqual([])
    expect(app.redis.calls).toStrictEqual([`hGetAll ${key}`])
  })
})
