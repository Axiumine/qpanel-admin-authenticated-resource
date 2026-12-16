import { readEmailChangeToken } from '@axiumine/qpanel-common/session/oneShotTokens'
import { RATE_LIMITS } from '@axiumine/qpanel-common/session/rateLimit'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import { ERROR_DEFINITIONS } from '../../src/errors/codes.mts'
import { createPasswordHasher } from '../../src/modules/account/passwords.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import { createFakeMailer, type FakeMailer } from '../support/mailer.mts'
import { KEYS, liveSession } from '../support/session.mts'

const CURRENT = 'Current-Passw0rd!'
const NEW_EMAIL = 'new.address@example.test'
const OLD_EMAIL = 'admin@example.test'
const REQUEST = `mutation ($newEmail: String!, $currentPassword: String!) {
  requestEmailChange(newEmail: $newEmail, currentPassword: $currentPassword)
}`
const USER_AGENT = 'qpanel-test/request-email-change'
const SELECT = 'select "password_hash", "email", "password_changed_at", "updated_at" from "qpanel"."admin" where "id" = $1'
const CHANGED_AT = new Date('2026-11-01T10:20:30.456Z')
/** When the `admin` row was last written: not the time of the password change, so a test sees which one is stored where. */
const UPDATED_AT = new Date('2026-11-15T07:08:09.123Z')
const AUDIT =
  'insert into "qpanel"."audit_event" ("action", "entity_type", "entity_id", "ip", "user_agent", "detail") values ($1, $2, $3, $4, $5, $6)'
const LIMITER_KEY = KEYS.rateLimit('email-change', '1')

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

/** The `admin` row the fake database answers: the stored hash, an address and the time of the last password change. */
const adminRow = (email: string = OLD_EMAIL) => ({
  password_hash: storedHash,
  email,
  password_changed_at: CHANGED_AT,
  updated_at: UPDATED_AT
})

async function start(
  config: {
    mail?: FakeMailer | null
    counters?: Record<string, number>
    email?: string | null
    rowEmail?: string
    familyId?: string
  } = {}
): Promise<{ app: TestApp; mail: FakeMailer | undefined }> {
  const mail = config.mail === null ? undefined : (config.mail ?? createFakeMailer())
  const session = config.email === null ? { adminId: '1' } : { adminId: '1', email: config.email ?? OLD_EMAIL }
  const claims = config.familyId === undefined ? session : { ...session, familyId: config.familyId }

  running = await startTestApp({
    redis: { ...liveSession(1800, claims), ...(config.counters === undefined ? {} : { counters: config.counters }) },
    ...(mail === undefined ? {} : { mail }),
    db: { rows: (sql) => (sql.startsWith('select "password_hash"') ? [adminRow(config.rowEmail)] : []) }
  })

  return { app: running, mail }
}

function request(app: TestApp, newEmail: string, currentPassword: string) {
  return app.post({ query: REQUEST, variables: { newEmail, currentPassword } }, { 'user-agent': USER_AGENT })
}

const errorCode = (response: { json: () => unknown }) =>
  ((response.json() as { errors?: { extensions: { code: string } }[] }).errors ?? []).map((error) => error.extensions.code)

/** The token the fake mailer was asked to put in the link: the only place it ever appears. */
function mailedToken(mail: FakeMailer): string {
  const link = mail.sent.find((entry) => entry.kind === 'link')

  if (link?.kind !== 'link') throw new Error('no link was mailed')

  return link.token
}

describe('Mutation.requestEmailChange', () => {
  it('mails a notice to the old address, then the link to the new one, and answers true', async () => {
    const { app, mail } = await start()
    const response = await request(app, NEW_EMAIL, CURRENT)

    expect(response.json()).toEqual({ data: { requestEmailChange: true } })
    expect(mail?.sent).toEqual([
      { kind: 'notice', oldEmail: OLD_EMAIL, newEmail: NEW_EMAIL },
      { kind: 'link', newEmail: NEW_EMAIL, token: mailedToken(mail as FakeMailer) }
    ])
  })

  it('stores the pending change under the token for 24 hours, one key, one set', async () => {
    const { app, mail } = await start()

    await request(app, NEW_EMAIL, CURRENT)

    const token = mailedToken(mail as FakeMailer)
    const key = KEYS.emailChange(token)

    expect(app.redis.string(key)?.expiresInSeconds).toBe(24 * 60 * 60)
    expect(await readEmailChangeToken({ get: () => Promise.resolve(app.redis.string(key)?.value) }, KEYS, token)).toEqual({
      newEmail: NEW_EMAIL,
      oldEmail: OLD_EMAIL,
      passwordChangedAt: CHANGED_AT,
      adminUpdatedAt: UPDATED_AT
    })
    expect(app.redis.calls.filter((call) => call.startsWith('set '))).toEqual([`set ${key}`])
  })

  // S-17: the link is bound to the row as it was. An address that goes away and comes back still writes the row, so the time moves.
  it('binds the change to the time the admin row was last written, which is not the time of the password change', async () => {
    const { app, mail } = await start()

    await request(app, NEW_EMAIL, CURRENT)

    const token = mailedToken(mail as FakeMailer)
    const stored = JSON.parse(app.redis.string(KEYS.emailChange(token))?.value ?? '{}') as Record<string, unknown>

    expect(stored['adminUpdatedAt']).toBe(UPDATED_AT.toISOString())
    expect(stored['passwordChangedAt']).toBe(CHANGED_AT.toISOString())
    expect(stored['adminUpdatedAt']).not.toBe(stored['passwordChangedAt'])
    expect(Object.keys(stored).sort()).toEqual(['adminUpdatedAt', 'newEmail', 'oldEmail', 'passwordChangedAt'])
  })

  it('binds the change to the address and the password time of the admin row, not to the session claim', async () => {
    const { app, mail } = await start({ rowEmail: 'row.address@example.test' })

    await request(app, NEW_EMAIL, CURRENT)

    const token = mailedToken(mail as FakeMailer)
    const stored = app.redis.string(KEYS.emailChange(token))?.value

    expect(await readEmailChangeToken({ get: () => Promise.resolve(stored) }, KEYS, token)).toMatchObject({
      oldEmail: 'row.address@example.test',
      passwordChangedAt: CHANGED_AT,
      adminUpdatedAt: UPDATED_AT
    })
    expect(mail?.sent[0]).toEqual({ kind: 'notice', oldEmail: 'row.address@example.test', newEmail: NEW_EMAIL })
  })

  it('writes a fresh token for every request, long enough to be unguessable', async () => {
    const { app, mail } = await start()

    await request(app, NEW_EMAIL, CURRENT)
    await request(app, 'another.address@example.test', CURRENT)

    const tokens = (mail?.sent ?? []).flatMap((entry) => (entry.kind === 'link' ? [entry.token] : []))

    expect(tokens).toHaveLength(2)
    expect(new Set(tokens).size).toBe(2)
    expect(tokens[0]).toMatch(/^[A-Za-z0-9_-]{43}$/u)
  })

  it('audits the request with the new address and nothing else, never the token', async () => {
    const { app, mail } = await start()

    await request(app, NEW_EMAIL, CURRENT)

    expect(app.fakeDb.queries.map((query) => query.sql)).toEqual([SELECT, AUDIT])
    expect(app.fakeDb.queries[1]?.parameters).toEqual([
      'email_change_requested',
      'admin',
      '1',
      '127.0.0.1',
      USER_AGENT,
      `{"newEmail":"${NEW_EMAIL}"}`
    ])
    expect(JSON.stringify(app.fakeDb.queries)).not.toContain(mailedToken(mail as FakeMailer))
  })

  it('does not write the admin row: the address changes only when the link is opened', async () => {
    const { app } = await start()

    await request(app, NEW_EMAIL, CURRENT)

    // The verb opens the statement: the select names the `updated_at` column, which is no write.
    expect(app.fakeDb.statements.some((sql) => /^\s*(update|delete)\s/iu.test(sql))).toBe(false)
    expect(app.fakeDb.transactions).toEqual([])
  })

  it('counts one hit of the email-change limiter for the admin, before anything else', async () => {
    const { app } = await start()

    await request(app, NEW_EMAIL, CURRENT)

    expect(RATE_LIMITS.emailChange).toEqual({ bucket: 'email-change', limit: 5, windowSeconds: 3600 })
    expect(app.redis.calls.slice(1, 3)).toEqual([`incr ${LIMITER_KEY}`, `expire ${LIMITER_KEY}`])
  })

  it('writes the new address in its normal form', async () => {
    const { app, mail } = await start()

    await request(app, '  New.Address@Example.TEST ', CURRENT)

    expect(mail?.sent[0]).toMatchObject({ newEmail: NEW_EMAIL })
    expect(app.fakeDb.queries[1]?.parameters[5]).toBe(`{"newEmail":"${NEW_EMAIL}"}`)
  })

  it.each([
    ['not an address', 'not an address'],
    ['empty', ''],
    ['the current address', OLD_EMAIL],
    ['the current address in capitals', 'ADMIN@Example.test']
  ])('answers BAD_USER_INPUT for a new address that is %s, with no database read and no mail', async (_label, newEmail) => {
    const { app, mail } = await start()
    const response = await request(app, newEmail, CURRENT)

    expect(errorCode(response)).toEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements).toEqual([])
    expect(mail?.sent).toEqual([])
    expect(app.redis.calls.some((call) => call.startsWith('set '))).toBe(false)
  })

  it('answers INVALID_PASSWORD for a wrong current password, audits the refusal, and sends nothing', async () => {
    const { app, mail } = await start()
    const response = await request(app, NEW_EMAIL, 'Another-Passw0rd!')

    expect(response.json()).toEqual({
      data: null,
      errors: [{ message: ERROR_DEFINITIONS.INVALID_PASSWORD.message, extensions: { code: 'INVALID_PASSWORD' } }]
    })
    expect(app.fakeDb.queries.map((query) => query.sql)).toEqual([SELECT, AUDIT])
    expect(app.fakeDb.queries[1]?.parameters).toEqual([
      'email_change_refused',
      'admin',
      '1',
      '127.0.0.1',
      USER_AGENT,
      '{"reason":"wrong_password"}'
    ])
    expect(mail?.sent).toEqual([])
    expect(app.redis.calls.some((call) => call.startsWith('set '))).toBe(false)
  })

  it('answers MAIL_UNAVAILABLE after the password check when mail is not set up, and stores no token', async () => {
    const { app } = await start({ mail: null })
    const response = await request(app, NEW_EMAIL, CURRENT)

    expect(response.json()).toEqual({
      data: null,
      errors: [{ message: ERROR_DEFINITIONS.MAIL_UNAVAILABLE.message, extensions: { code: 'MAIL_UNAVAILABLE' } }]
    })
    expect(app.fakeDb.statements).toEqual([SELECT])
    expect(app.redis.calls.some((call) => call.startsWith('set '))).toBe(false)
  })

  it('tells a stranger nothing about the mail setup: a wrong password still answers INVALID_PASSWORD', async () => {
    const { app } = await start({ mail: null })

    expect(errorCode(await request(app, NEW_EMAIL, 'Another-Passw0rd!'))).toEqual(['INVALID_PASSWORD'])
  })

  it.each([
    ['the notice', { noticeFails: true }, ['notice']],
    ['the link', { linkFails: true }, ['notice', 'link']]
  ])('deletes the token and answers MAIL_FAILED when %s is refused', async (_label, failure, kinds) => {
    const { app, mail } = await start({ mail: createFakeMailer(failure) })
    const response = await request(app, NEW_EMAIL, CURRENT)

    expect(response.json()).toEqual({
      data: null,
      errors: [{ message: ERROR_DEFINITIONS.MAIL_FAILED.message, extensions: { code: 'MAIL_FAILED' } }]
    })
    expect(mail?.sent.map((entry) => entry.kind)).toEqual(kinds)

    const setCall = app.redis.calls.find((call) => call.startsWith('set '))
    const key = (setCall ?? '').slice('set '.length)

    expect(key).toMatch(/email-change:/u)
    expect(app.redis.calls.filter((call) => call === `del ${key}`)).toHaveLength(1)
    expect(app.redis.string(key)).toBeUndefined()
    expect(app.fakeDb.statements).toEqual([SELECT, AUDIT])
  })

  it('sends the link to the new address only after the notice to the old one was accepted', async () => {
    const { app, mail } = await start({ mail: createFakeMailer({ noticeFails: true }) })

    await request(app, NEW_EMAIL, CURRENT)

    expect(mail?.sent.some((entry) => entry.kind === 'link')).toBe(false)
  })

  it('answers RATE_LIMITED past the fifth request of the hour, with no database read and no mail', async () => {
    const { app, mail } = await start({ counters: { [LIMITER_KEY]: RATE_LIMITS.emailChange.limit } })
    const response = await request(app, NEW_EMAIL, CURRENT)

    expect(errorCode(response)).toEqual(['RATE_LIMITED'])
    expect(app.fakeDb.statements).toEqual([])
    expect(mail?.sent).toEqual([])
  })

  // A thief who holds one access token spends that login's allowance and nobody else's.
  it('counts the requests of a login on their own, not those of the admin or of another login', async () => {
    const { app } = await start({
      familyId: 'family-of-the-caller',
      counters: {
        [KEYS.rateLimit('email-change', '1')]: RATE_LIMITS.emailChange.limit,
        [KEYS.rateLimit('email-change', 'family-of-another-device')]: RATE_LIMITS.emailChange.limit
      }
    })

    expect((await request(app, NEW_EMAIL, CURRENT)).json()).toEqual({ data: { requestEmailChange: true } })
    expect(app.redis.calls).toContain(`incr ${KEYS.rateLimit('email-change', 'family-of-the-caller')}`)
    expect(app.redis.calls).not.toContain(`incr ${LIMITER_KEY}`)
  })

  it('refuses the request of a login whose own allowance is spent', async () => {
    const { app, mail } = await start({
      familyId: 'family-of-the-caller',
      counters: { [KEYS.rateLimit('email-change', 'family-of-the-caller')]: RATE_LIMITS.emailChange.limit }
    })

    expect(errorCode(await request(app, NEW_EMAIL, CURRENT))).toEqual(['RATE_LIMITED'])
    expect(mail?.sent).toEqual([])
  })

  it('lets the fifth request of the hour through', async () => {
    const { app } = await start({ counters: { [LIMITER_KEY]: RATE_LIMITS.emailChange.limit - 1 } })

    expect((await request(app, NEW_EMAIL, CURRENT)).json()).toEqual({ data: { requestEmailChange: true } })
  })

  it('answers UNAUTHENTICATED, without counting a request, when the session carries no email', async () => {
    const { app, mail } = await start({ email: null })

    expect(errorCode(await request(app, NEW_EMAIL, CURRENT))).toEqual(['UNAUTHENTICATED'])
    expect(app.redis.calls.some((call) => call.startsWith('incr '))).toBe(false)
    expect(mail?.sent).toEqual([])
  })

  it('answers 500 and reports once when the request cannot be audited, and then sends no mail and stores no token', async () => {
    const mail = createFakeMailer()

    running = await startTestApp({
      redis: liveSession(1800),
      mail,
      db: {
        failsOn: /insert into "qpanel"."audit_event"/u,
        rows: (sql) => (sql.startsWith('select "password_hash"') ? [adminRow()] : [])
      }
    })

    const response = await request(running, NEW_EMAIL, CURRENT)

    expect(errorCode(response)).toEqual(['INTERNAL_SERVER_ERROR'])
    expect(running.reported).toHaveLength(1)
    expect(mail.sent).toEqual([])
    expect(running.redis.calls.some((call) => call.startsWith('set '))).toBe(false)
  })

  it('never puts a password, a hash or a token in a response', async () => {
    const { app, mail } = await start()
    const refused = await request(app, NEW_EMAIL, 'Another-Passw0rd!')
    const accepted = await request(app, NEW_EMAIL, CURRENT)

    for (const response of [refused, accepted]) {
      for (const secret of [CURRENT, 'Another-Passw0rd!', storedHash, mailedToken(mail as FakeMailer)]) {
        expect(response.text).not.toContain(secret)
      }
    }
  })

  it('needs a session: the mutation is not reachable without the access token', async () => {
    const { app, mail } = await start()
    const response = await app.post(
      { query: REQUEST, variables: { newEmail: NEW_EMAIL, currentPassword: CURRENT } },
      { authorization: '' }
    )

    expect(response.status).toBe(498)
    expect(mail?.sent).toEqual([])
  })
})
