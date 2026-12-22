import { RATE_LIMITS } from '@axiumine/qpanel-common/session/rateLimit'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import { ERROR_DEFINITIONS } from '../../src/errors/codes.mts'
import { createPasswordHasher } from '../../src/modules/account/passwords.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import type { FakeRedisOptions } from '../support/fakeRedis.mts'
import { KEYS, liveSession, LOGINS, OTHER_FAMILY, OWN_FAMILY, twoLogins } from '../support/session.mts'

const CURRENT = 'Current-Passw0rd!'
const NEW = 'Brand-New-Passw0rd!'
const CHANGE = `mutation ($currentPassword: String!, $newPassword: String!) {
  changePassword(currentPassword: $currentPassword, newPassword: $newPassword) { endedSessions signedOut }
}`
const USER_AGENT = 'qpanel-test/change-password'
const SELECT = 'select "password_hash", "email", "password_changed_at", "updated_at" from "qpanel"."admin" where "id" = $1'
const UPDATE =
  'update "qpanel"."admin" set "password_hash" = $1, "password_changed_at" = now() where "id" = $2 and "password_hash" = $3 returning "id"'
const LOCK = 'lock table qpanel.admin in access exclusive mode'
const AUDIT =
  'insert into "qpanel"."audit_event" ("action", "entity_type", "entity_id", "ip", "user_agent", "detail") values ($1, $2, $3, $4, $5, $6)'

const UPDATED_AT = new Date('2026-11-02T08:09:10.111Z')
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

/** The service over fakes; the `admin` row answers `password_hash` (or nothing) and the update answers its row. */
async function start(
  config: { redis?: FakeRedisOptions; admin?: boolean; updateRows?: number; failsOn?: RegExp; onCommit?: () => void } = {}
): Promise<TestApp> {
  running = await startTestApp({
    redis: config.redis ?? twoLogins(),
    db: {
      ...(config.failsOn === undefined ? {} : { failsOn: config.failsOn }),
      ...(config.onCommit === undefined ? {} : { onCommit: config.onCommit }),
      rows: (sql) => {
        if (sql.startsWith('select "password_hash"'))
          return config.admin === false ? [] : [{ password_hash: storedHash, updated_at: UPDATED_AT }]
        if (sql.startsWith('update "qpanel"."admin"')) return Array.from({ length: config.updateRows ?? 1 }, () => ({ id: 1 }))

        return []
      }
    }
  })

  return running
}

function change(app: TestApp, currentPassword: string, newPassword: string) {
  return app.post({ query: CHANGE, variables: { currentPassword, newPassword } }, { 'user-agent': USER_AGENT })
}

const errorCode = (response: { json: () => unknown }) =>
  ((response.json() as { errors?: { extensions: { code: string } }[] }).errors ?? []).map((error) => error.extensions.code)

describe('Mutation.changePassword', () => {
  it('changes the password and ends every other session, and keeps the caller signed in', async () => {
    const app = await start()
    const response = await change(app, CURRENT, NEW)

    expect(response.status).toBe(200)
    expect(response.json()).toEqual({ data: { changePassword: { endedSessions: 1, signedOut: false } } })
    expect(app.redis.hash(LOGINS.otherAccess)).toBeUndefined()
    expect(app.redis.hash(LOGINS.otherRefresh)).toBeUndefined()
    expect(app.redis.hash(LOGINS.ownAccess)).toMatchObject({ familyId: OWN_FAMILY })
    expect(app.redis.hash(LOGINS.ownRefresh)).toMatchObject({ familyId: OWN_FAMILY })
    expect(app.redis.hash(LOGINS.index)).toEqual({ 'made-up-field-of-the-caller': '1' })
  })

  it('reads the row, locks the table, writes the new hash with the time, then the audit row, in one transaction', async () => {
    const app = await start()

    await change(app, CURRENT, NEW)

    expect(app.fakeDb.queries.map((query) => query.sql)).toEqual([SELECT, LOCK, UPDATE, AUDIT])
    expect(app.fakeDb.queries[0]?.parameters).toEqual([1])
    expect(app.fakeDb.queries[2]?.parameters).toHaveLength(3)
    expect(app.fakeDb.queries[2]?.parameters[1]).toBe(1)
    // the row changes only while it still holds the hash the current password was checked against
    expect(app.fakeDb.queries[2]?.parameters[2]).toBe(storedHash)
    expect(app.fakeDb.queries[3]?.parameters).toEqual([
      'password_changed',
      'admin',
      '1',
      '127.0.0.1',
      USER_AGENT,
      '{"endedSessions":1}'
    ])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('stores a bcrypt hash of the new password, never the password itself', async () => {
    const app = await start()

    await change(app, CURRENT, NEW)

    const stored = app.fakeDb.queries[2]?.parameters[0]

    expect(stored).toMatch(/^\$2[aby]\$04\$[./A-Za-z0-9]{53}$/)
    expect(await hasher.verify(NEW, stored as string)).toBe(true)
    expect(await hasher.verify(CURRENT, stored as string)).toBe(false)
  })

  it('counts one hit of the password-change limiter for the login of the caller, a key of its own', async () => {
    const app = await start()

    await change(app, CURRENT, NEW)

    const limiterKey = KEYS.rateLimit('password-change', OWN_FAMILY)

    expect(RATE_LIMITS.passwordChange).toEqual({ bucket: 'password-change', limit: 10, windowSeconds: 3600 })
    expect(app.redis.calls.slice(0, 3)).toEqual([`hGetAll ${LOGINS.ownAccess}`, `incr ${limiterKey}`, `expire ${limiterKey}`])
  })

  it('ends every session, the caller included, when the access hash carries no login family, and says so', async () => {
    const app = await start({ redis: twoLogins({ withFamily: false }) })
    const response = await change(app, CURRENT, NEW)

    expect(response.json()).toEqual({ data: { changePassword: { endedSessions: 2, signedOut: true } } })
    for (const key of Object.values(LOGINS)) expect(app.redis.hash(key)).toBeUndefined()
    expect(app.fakeDb.queries[3]?.parameters[5]).toBe('{"endedSessions":2}')
  })

  it('answers INVALID_PASSWORD for a wrong current password, audits the refusal, and changes nothing', async () => {
    const app = await start()
    const response = await change(app, 'Another-Passw0rd!', NEW)

    expect(response.json()).toEqual({
      data: null,
      errors: [{ message: ERROR_DEFINITIONS.INVALID_PASSWORD.message, extensions: { code: 'INVALID_PASSWORD' } }]
    })
    expect(app.fakeDb.queries.map((query) => query.sql)).toEqual([SELECT, AUDIT])
    expect(app.fakeDb.queries[1]?.parameters).toEqual([
      'password_change_refused',
      'admin',
      '1',
      '127.0.0.1',
      USER_AGENT,
      '{"reason":"wrong_password"}'
    ])
    expect(app.fakeDb.transactions).toEqual([])
    expect(app.redis.hash(LOGINS.otherAccess)).toBeDefined()
    expect(app.redis.hash(LOGINS.otherRefresh)).toBeDefined()
  })

  it('answers WEAK_PASSWORD for a new password that breaks the policy, before it reads the row', async () => {
    const app = await start()
    const response = await change(app, CURRENT, 'short')

    expect(response.json()).toEqual({
      data: null,
      errors: [{ message: ERROR_DEFINITIONS.WEAK_PASSWORD.message, extensions: { code: 'WEAK_PASSWORD' } }]
    })
    expect(app.fakeDb.statements).toEqual([])
  })

  it('refuses a new password that contains the name part of the session email', async () => {
    const app = await start()

    expect(errorCode(await change(app, CURRENT, 'My-Admin-Passw0rd!'))).toEqual(['WEAK_PASSWORD'])
  })

  it('answers RATE_LIMITED past the tenth attempt of the hour, without a database read, a bcrypt or a revocation', async () => {
    const app = await start({
      redis: {
        ...twoLogins(),
        counters: { [KEYS.rateLimit('password-change', OWN_FAMILY)]: RATE_LIMITS.passwordChange.limit }
      }
    })
    const response = await change(app, CURRENT, NEW)

    expect(errorCode(response)).toEqual(['RATE_LIMITED'])
    expect(app.fakeDb.statements).toEqual([])
    expect(app.redis.hash(LOGINS.otherAccess)).toBeDefined()
  })

  it('lets the tenth attempt of the hour through', async () => {
    const app = await start({
      redis: {
        ...twoLogins(),
        counters: { [KEYS.rateLimit('password-change', OWN_FAMILY)]: RATE_LIMITS.passwordChange.limit - 1 }
      }
    })

    expect((await change(app, CURRENT, NEW)).json()).toMatchObject({ data: { changePassword: { signedOut: false } } })
  })

  // A thief who holds one access token can spend that login's allowance, and nobody else's: the admin's other device goes on.
  it('counts the attempts of a login on their own: the allowance of another login, or of the admin as a whole, is not spent', async () => {
    const app = await start({
      redis: {
        ...twoLogins(),
        counters: {
          [KEYS.rateLimit('password-change', OTHER_FAMILY)]: RATE_LIMITS.passwordChange.limit,
          [KEYS.rateLimit('password-change', '1')]: RATE_LIMITS.passwordChange.limit
        }
      }
    })

    expect((await change(app, CURRENT, NEW)).json()).toMatchObject({ data: { changePassword: { signedOut: false } } })
    expect(app.redis.calls).toContain(`incr ${KEYS.rateLimit('password-change', OWN_FAMILY)}`)
    expect(app.redis.calls).not.toContain(`incr ${KEYS.rateLimit('password-change', '1')}`)
  })

  it('counts a login that has no family (minted by qpanel-common 0.1.0) under the admin', async () => {
    const app = await start({ redis: { ...twoLogins({ withFamily: false }) } })

    await change(app, CURRENT, NEW)

    expect(app.redis.calls).toContain(`incr ${KEYS.rateLimit('password-change', '1')}`)
  })

  it('answers UNAUTHENTICATED, without counting an attempt, when the session carries no email', async () => {
    const app = await start({ redis: liveSession(1800, { adminId: '1', familyId: OWN_FAMILY }) })
    const response = await change(app, CURRENT, NEW)

    expect(errorCode(response)).toEqual(['UNAUTHENTICATED'])
    expect(app.redis.calls).toEqual([`hGetAll ${LOGINS.ownAccess}`])
    expect(app.fakeDb.statements).toEqual([])
  })

  it('answers UNAUTHENTICATED when there is no admin row behind a valid session', async () => {
    const app = await start({ admin: false })

    expect(errorCode(await change(app, CURRENT, NEW))).toEqual(['UNAUTHENTICATED'])
    expect(app.fakeDb.statements).toEqual([SELECT])
  })

  it('rolls the change back and answers 500 when the audit row cannot be written, and reports it once', async () => {
    const app = await start({ failsOn: /insert into "qpanel"."audit_event"/u })
    const response = await change(app, CURRENT, NEW)

    expect(errorCode(response)).toEqual(['INTERNAL_SERVER_ERROR'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
    expect(app.reported).toHaveLength(1)
  })

  it('rolls the change back when the other sessions cannot be ended', async () => {
    const app = await start({ redis: { ...twoLogins(), failDeletes: true } })
    const response = await change(app, CURRENT, NEW)

    expect(errorCode(response)).toEqual(['INTERNAL_SERVER_ERROR'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
    expect(app.fakeDb.statements).toEqual([SELECT, LOCK, UPDATE])
  })

  it('refuses the change when the password was changed since it was checked: INVALID_PASSWORD, audited, no session ended', async () => {
    const app = await start({ updateRows: 0 })
    const response = await change(app, CURRENT, NEW)

    expect(response.json()).toEqual({
      data: null,
      errors: [{ message: ERROR_DEFINITIONS.INVALID_PASSWORD.message, extensions: { code: 'INVALID_PASSWORD' } }]
    })
    expect(app.fakeDb.statements).toEqual([SELECT, LOCK, UPDATE, AUDIT])
    expect(app.fakeDb.queries[3]?.parameters).toEqual([
      'password_change_refused',
      'admin',
      '1',
      '127.0.0.1',
      USER_AGENT,
      '{"reason":"password_changed_meanwhile"}'
    ])
    // the transaction wrote nothing, and the refusal is written outside it
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
    expect(app.redis.hash(LOGINS.otherAccess)).toBeDefined()
    expect(app.redis.hash(LOGINS.otherRefresh)).toBeDefined()
    expect(app.redis.hash(LOGINS.ownAccess)).toBeDefined()
    expect(app.redis.calls.some((call) => call.startsWith('hKeys '))).toBe(false)
  })

  it('ends, after the commit, a session that was opened while the change was not yet committed', async () => {
    const late = { access: KEYS.session('access:late'), refresh: KEYS.sessionFromIndexField('made-up-field-of-a-late-login') }
    const app: TestApp = await start({
      // a login with the old password that read the old hash and stored its session after the first revocation
      onCommit: () => {
        app.redis.put(late.access, { adminId: '1', familyId: 'made-up-late-family' })
        app.redis.put(late.refresh, { adminId: '1', familyId: 'made-up-late-family', accessKey: late.access })
        app.redis.put(LOGINS.index, { 'made-up-field-of-a-late-login': '1' })
      }
    })
    const response = await change(app, CURRENT, NEW)

    expect(response.json()).toEqual({ data: { changePassword: { endedSessions: 2, signedOut: false } } })
    expect(app.redis.hash(late.access)).toBeUndefined()
    expect(app.redis.hash(late.refresh)).toBeUndefined()
    expect(app.redis.hash(LOGINS.ownAccess)).toBeDefined()
    expect(app.redis.hash(LOGINS.ownRefresh)).toBeDefined()
    expect(app.redis.hash(LOGINS.index)).toEqual({ 'made-up-field-of-the-caller': '1' })
    // the audit row is the transaction's: it counts what the transaction ended
    expect(app.fakeDb.queries[3]?.parameters[5]).toBe('{"endedSessions":1}')
    expect(app.reported).toEqual([])
  })

  it('ends a late session of a caller with no login family after the commit too', async () => {
    const lateRefresh = KEYS.sessionFromIndexField('made-up-field-of-a-late-login')
    const app: TestApp = await start({
      redis: twoLogins({ withFamily: false }),
      onCommit: () => {
        app.redis.put(lateRefresh, { adminId: '1' })
        app.redis.put(LOGINS.index, { 'made-up-field-of-a-late-login': '1' })
      }
    })

    expect((await change(app, CURRENT, NEW)).json()).toEqual({ data: { changePassword: { endedSessions: 3, signedOut: true } } })
    expect(app.redis.hash(lateRefresh)).toBeUndefined()
  })

  it('answers the change, and reports the failure, when the sessions cannot be swept again after the commit', async () => {
    const app: TestApp = await start({
      onCommit: () => {
        app.redis.hKeys = () => Promise.reject(new Error('redis is down'))
      }
    })
    const response = await change(app, CURRENT, NEW)

    expect(response.json()).toEqual({ data: { changePassword: { endedSessions: 1, signedOut: false } } })
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
    expect(app.reported).toHaveLength(1)
    expect((app.reported[0] as Error).message).toBe('redis is down')
  })

  // What "sign out everywhere" does to the session this request was authenticated with: its access hash is deleted.
  const signOut = (app: TestApp) => void app.redis.del(LOGINS.ownAccess)

  it.each([
    ['while the password was being checked and hashed', 'select "password_hash"', 'with'],
    ['after the other sessions were ended and before the commit', 'insert into "qpanel"."audit_event"', 'with'],
    ['before its sessions were ended, for a caller with no login family', 'update "qpanel"."admin"', 'without']
  ])('does not apply a change when the caller was signed out %s', async (_when, statement, family) => {
    const app: TestApp = await startTestApp({
      redis: twoLogins({ withFamily: family === 'with' }),
      db: {
        rows: (sql) => {
          if (sql.startsWith(statement)) signOut(app)
          if (sql.startsWith('select "password_hash"')) return [{ password_hash: storedHash, updated_at: UPDATED_AT }]

          return sql.startsWith('update "qpanel"."admin"') ? [{ id: 1 }] : []
        }
      }
    })
    running = app

    const response = await change(app, CURRENT, NEW)

    expect(errorCode(response)).toEqual(['UNAUTHENTICATED'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
    expect(app.reported).toEqual([])
    // with no family to spare, the caller is looked at first and nothing else is ended
    expect(app.redis.hash(LOGINS.otherAccess) === undefined).toBe(family === 'with')
  })

  it('never puts a password in a response, an error or the audit row', async () => {
    const app = await start()
    const refused = await change(app, 'Another-Passw0rd!', NEW)
    const changed = await change(app, CURRENT, NEW)

    for (const response of [refused, changed]) {
      for (const secret of [CURRENT, NEW, 'Another-Passw0rd!', storedHash]) expect(response.text).not.toContain(secret)
    }
    for (const query of app.fakeDb.queries.filter((candidate) => candidate.sql === AUDIT)) {
      expect(JSON.stringify(query.parameters)).not.toMatch(/Passw0rd|\$2[aby]\$/u)
    }
  })

  it('needs a session: the mutation is not reachable without the access token', async () => {
    const app = await start()
    const response = await app.post(
      { query: CHANGE, variables: { currentPassword: CURRENT, newPassword: NEW } },
      { authorization: '' }
    )

    expect(response.status).toBe(498)
    expect(app.fakeDb.statements).toEqual([])
  })

  it('other family, other fixtures: the login of another device is the one that goes', () => {
    expect(OTHER_FAMILY).not.toBe(OWN_FAMILY)
  })
})
