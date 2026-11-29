import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import { EMAIL_CHANGE_TTL_SECONDS, readEmailChangeToken } from '@thedoctorweb_agency/qpanel-common/session/oneShotTokens'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { SendMail } from '../../src/mail/mailer.mts'
import { createPasswordHasher } from '../../src/modules/account/passwords.mts'
import { auditEventsFor, uniqueUserAgent } from '../support/audit.mts'
import { openTestDatabase, useEmptyAdminTable } from '../support/db.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * `requestEmailChange` against the real thing: PostgreSQL as `qpanel_test_app` (the `admin` row is read, never written, and the audit
 * row is appended) and the Redis cluster as `qpanel_dev` (the pending address under its token's digest, with its 24 hours). No mail
 * leaves the machine: the service gets a `sendMail` that records the messages, and the mail variables are made up (`startLiveService`).
 */
const CURRENT = 'Current-Passw0rd!'
const NEW_EMAIL = 'new.address@example.test'
const hasher = createPasswordHasher(4)
const REQUEST = `mutation ($newEmail: String!, $currentPassword: String!) {
  requestEmailChange(newEmail: $newEmail, currentPassword: $currentPassword)
}`

interface Sent {
  readonly to: string
  readonly text: string
}

let service: LiveService
let db: Kysely<Database>
let sent: Sent[] = []
/** The index (0 is the notice, 1 the link) of the first mail the fake SocketLabs refuses; none by default. */
let refuseFrom: number | undefined

const sendMail: SendMail = (message) => {
  sent.push({ to: message.to, text: message.text ?? '' })

  return Promise.resolve(
    refuseFrom !== undefined && sent.length - 1 >= refuseFrom ? { ok: false, code: 'Timeout' } : { ok: true }
  )
}

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService({ sendMail })
})

afterAll(async () => {
  await service.stop()
  await db.destroy()
})

useEmptyAdminTable(() => db)

beforeEach(async () => {
  sent = []
  refuseFrom = undefined
  service.reported.length = 0
  await service.run.cluster.del(service.keys.rateLimit('email-change', '1'))
  await db
    .insertInto('admin')
    .values({ email: 'admin@example.test', passwordHash: await hasher.hash(CURRENT) })
    .execute()
})

async function request(authorization: string, userAgent: string, newEmail: string, currentPassword: string) {
  const response = await fetch(`${service.url}/admin-authenticated-resource`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': userAgent, authorization },
    body: JSON.stringify({ query: REQUEST, variables: { newEmail, currentPassword } })
  })

  return (await response.json()) as { data: unknown; errors?: { message: string; extensions: { code: string } }[] }
}

/** The token in the link of the mail to the new address: the only place it leaves the service. */
function tokenMailed(): string {
  const link = sent.find((message) => message.to === NEW_EMAIL)
  const token = /confirm-email\?token=([A-Za-z0-9_-]+)/u.exec(link?.text ?? '')?.[1]

  if (token === undefined) throw new Error('no link was mailed')

  return token
}

describe('Mutation.requestEmailChange', () => {
  it('stores the pending change under the token for 24 hours, mails the old address first, audits it, and changes nothing else', async () => {
    const userAgent = uniqueUserAgent('request-email-change')
    const { authorization } = await service.login()
    const before = await db.selectFrom('admin').selectAll().executeTakeFirstOrThrow()

    const answer = await request(authorization, userAgent, NEW_EMAIL, CURRENT)

    expect(answer).toEqual({ data: { requestEmailChange: true } })
    expect(sent.map((message) => message.to)).toEqual(['admin@example.test', NEW_EMAIL])
    expect(sent[0]?.text).not.toContain('confirm-email')

    const key = service.keys.emailChange(tokenMailed())

    expect(await readEmailChangeToken(service.run.cluster, service.keys, tokenMailed())).toStrictEqual({
      newEmail: NEW_EMAIL,
      oldEmail: 'admin@example.test',
      passwordChangedAt: before.passwordChangedAt
    })
    expect(await service.run.cluster.ttl(key)).toBeGreaterThan(EMAIL_CHANGE_TTL_SECONDS - 60)
    expect(await service.run.cluster.ttl(key)).toBeLessThanOrEqual(EMAIL_CHANGE_TTL_SECONDS)
    expect(await auditEventsFor(db, userAgent)).toEqual([
      {
        action: 'email_change_requested',
        entityType: 'admin',
        entityId: '1',
        ip: '127.0.0.1',
        userAgent,
        detail: { newEmail: NEW_EMAIL }
      }
    ])
    expect(await db.selectFrom('admin').selectAll().executeTakeFirstOrThrow()).toEqual(before)
    expect(service.reported).toEqual([])
  })

  it('refuses a wrong current password, audits the refusal, and sends and stores nothing', async () => {
    const userAgent = uniqueUserAgent('request-email-change-refused')
    const { authorization } = await service.login()

    const answer = await request(authorization, userAgent, NEW_EMAIL, 'Another-Passw0rd!')

    expect(answer).toEqual({
      data: null,
      errors: [{ message: 'Invalid password', extensions: { code: 'INVALID_PASSWORD' } }]
    })
    expect(sent).toEqual([])
    expect((await auditEventsFor(db, userAgent)).map((event) => [event.action, event.detail])).toEqual([
      ['email_change_refused', { reason: 'wrong_password' }]
    ])
  })

  it.each([
    ['the notice', 0, ['admin@example.test']],
    ['the link', 1, ['admin@example.test', NEW_EMAIL]]
  ])('answers MAIL_FAILED and leaves no pending address when %s is refused', async (_label, from, recipients) => {
    const userAgent = uniqueUserAgent('request-email-change-mail-failed')
    const { authorization } = await service.login()

    refuseFrom = from

    const answer = await request(authorization, userAgent, NEW_EMAIL, CURRENT)

    expect(answer).toMatchObject({ data: null, errors: [{ extensions: { code: 'MAIL_FAILED' } }] })
    expect(sent.map((message) => message.to)).toEqual(recipients)
    // a token that was mailed must be dead; a token never mailed cannot be looked up, so the link's own is the one checked
    if (from === 1) expect(await service.run.cluster.get(service.keys.emailChange(tokenMailed()))).toBeNull()
    expect(service.reported).toHaveLength(1)
    expect(String(service.reported[0])).not.toMatch(/example\.test/u)
    expect((await auditEventsFor(db, userAgent)).map((event) => event.action)).toEqual(['email_change_requested'])
  })

  it('refuses the address the admin already has, whatever its case, before it reads the password', async () => {
    const userAgent = uniqueUserAgent('request-email-change-same')
    const { authorization } = await service.login()

    const answer = await request(authorization, userAgent, 'Admin@Example.TEST', CURRENT)

    expect(answer).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(sent).toEqual([])
    expect(await auditEventsFor(db, userAgent)).toEqual([])
  })
})
