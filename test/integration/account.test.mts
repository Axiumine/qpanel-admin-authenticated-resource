import { setTimeout as sleep } from 'node:timers/promises'

import type { Database } from '@axiumine/qpanel-common/db/schema'
import { revokeAllSessions } from '@axiumine/qpanel-common/session/revoke'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { type OpenDatastores, openDatastores } from '../../src/datastores.mts'
import { createPasswordHasher } from '../../src/modules/account/passwords.mts'
import { auditEventsFor, uniqueUserAgent } from '../support/audit.mts'
import { openTestDatabase, useEmptyAdminTable } from '../support/db.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The account operations against the real thing: PostgreSQL as `qpanel_test_app` (the `admin` singleton, under the admin lock
 * every test that touches it holds) and the Redis cluster as `qpanel_dev`. What the unit tests cannot show and these do: that the
 * SQL is right (the column names, `now()`, the `citext` email), that the app role may update `admin` and append to `audit_event`,
 * and that qpanel-common's revocation, which walks several keys, runs on the cluster under the ACL (no CROSSSLOT, no NOPERM).
 */
const CURRENT = 'Current-Passw0rd!'
const NEW = 'Brand-New-Passw0rd!'
const hasher = createPasswordHasher(4)

let service: LiveService
let db: Kysely<Database>
/** What happens before the service reads its session index, which a password change does inside its transaction and after it. */
let beforeIndexRead: (() => Promise<void>) | undefined

/** The real datastores, with the test acting before the index is read. */
const open: OpenDatastores = async (config, report) => {
  const stores = await openDatastores(config, report)
  const redis = new Proxy(stores.redis, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property)

      if (typeof member !== 'function') return member

      return async (...args: unknown[]) => {
        if (property === 'hKeys') await beforeIndexRead?.()

        return (member as (...a: unknown[]) => unknown).apply(target, args)
      }
    }
  })

  return { ...stores, redis }
}

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService({ open })
})

afterAll(async () => {
  await service.stop()
  await db.destroy()
})

useEmptyAdminTable(() => db)

beforeEach(async () => {
  beforeIndexRead = undefined
  // Sessions of an earlier test are not this test's "other sessions".
  await service.run.cluster.del(service.keys.sessionIndex('1'))
  await db
    .insertInto('admin')
    .values({ email: 'admin@example.test', passwordHash: await hasher.hash(CURRENT) })
    .execute()
})

function post(authorization: string, userAgent: string, query: string, variables: Record<string, string> = {}) {
  return fetch(`${service.url}/admin-authenticated-resource`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': userAgent, authorization },
    body: JSON.stringify({ query, variables })
  })
}

const CHANGE = `mutation ($currentPassword: String!, $newPassword: String!) {
  changePassword(currentPassword: $currentPassword, newPassword: $newPassword) { endedSessions signedOut }
}`

describe('Mutation.changePassword', () => {
  it('changes the hash, stamps the time, audits it, ends the other device and keeps this one signed in', async () => {
    const userAgent = uniqueUserAgent('change-password')
    const here = await service.login()
    const there = await service.login()
    const before = await db.selectFrom('admin').select(['passwordHash', 'passwordChangedAt']).executeTakeFirstOrThrow()

    const response = await post(here.authorization, userAgent, CHANGE, { currentPassword: CURRENT, newPassword: NEW })
    const after = await db.selectFrom('admin').select(['passwordHash', 'passwordChangedAt']).executeTakeFirstOrThrow()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { changePassword: { endedSessions: 1, signedOut: false } } })
    expect(after.passwordHash).not.toBe(before.passwordHash)
    expect(await hasher.verify(NEW, after.passwordHash)).toBe(true)
    expect(await hasher.verify(CURRENT, after.passwordHash)).toBe(false)
    expect(after.passwordChangedAt.getTime()).toBeGreaterThan(before.passwordChangedAt.getTime())
    expect(await auditEventsFor(db, userAgent)).toEqual([
      {
        action: 'password_changed',
        entityType: 'admin',
        entityId: '1',
        ip: '127.0.0.1',
        userAgent,
        detail: { endedSessions: 1 }
      }
    ])
    expect((await post(here.authorization, userAgent, '{ me { email } }')).status).toBe(200)
    expect((await post(there.authorization, userAgent, '{ me { email } }')).status).toBe(498)
    expect(service.reported).toEqual([])
  })

  it('refuses a wrong current password, audits the refusal, and leaves the hash and the other device alone', async () => {
    const userAgent = uniqueUserAgent('change-password-refused')
    const here = await service.login()
    const there = await service.login()
    const before = await db.selectFrom('admin').select('passwordHash').executeTakeFirstOrThrow()

    const response = await post(here.authorization, userAgent, CHANGE, {
      currentPassword: 'Another-Passw0rd!',
      newPassword: NEW
    })
    const after = await db.selectFrom('admin').select('passwordHash').executeTakeFirstOrThrow()

    expect(await response.json()).toEqual({
      data: null,
      errors: [{ message: 'Invalid password', extensions: { code: 'INVALID_PASSWORD' } }]
    })
    expect(after.passwordHash).toBe(before.passwordHash)
    expect((await auditEventsFor(db, userAgent)).map((event) => [event.action, event.detail])).toEqual([
      ['password_change_refused', { reason: 'wrong_password' }]
    ])
    expect((await post(there.authorization, userAgent, '{ me { email } }')).status).toBe(200)
  })

  it('lets one of two changes that both checked the old password through, and refuses the other', async () => {
    const userAgent = uniqueUserAgent('change-password-twice')
    const callers = [await service.login(), await service.login()]
    const passwords = [NEW, 'Another-New-Passw0rd!']
    const requests: Promise<Response>[] = []

    // This transaction holds the row: both requests check the current password and hash their own before either can write.
    await db.transaction().execute(async (holder) => {
      await holder.selectFrom('admin').select('id').forUpdate().execute()

      for (const [index, caller] of callers.entries()) {
        requests.push(
          post(caller.authorization, userAgent, CHANGE, { currentPassword: CURRENT, newPassword: passwords[index] as string })
        )
      }
      await sleep(1000)
    })

    const answers = await Promise.all(
      requests.map(async (request) => (await (await request).json()) as { errors?: { extensions: { code: string } }[] })
    )
    const winners = answers.flatMap((answer, index) => (answer.errors === undefined ? [index] : []))
    const after = await db.selectFrom('admin').select('passwordHash').executeTakeFirstOrThrow()

    expect(winners).toHaveLength(1)
    expect(answers.flatMap((answer) => answer.errors?.map((error) => error.extensions.code) ?? [])).toEqual(['INVALID_PASSWORD'])
    expect(await hasher.verify(passwords[winners[0] as number] as string, after.passwordHash)).toBe(true)
    expect(
      (await auditEventsFor(db, userAgent)).map((event) => event.action).sort((first, second) => first.localeCompare(second))
    ).toEqual(['password_change_refused', 'password_changed'])
    expect(service.reported).toEqual([])
  })

  it('refuses a weak new password without touching the row', async () => {
    const userAgent = uniqueUserAgent('change-password-weak')
    const here = await service.login()
    const before = await db.selectFrom('admin').select('passwordHash').executeTakeFirstOrThrow()

    const response = await post(here.authorization, userAgent, CHANGE, { currentPassword: CURRENT, newPassword: 'short' })

    expect(await response.json()).toMatchObject({ errors: [{ extensions: { code: 'WEAK_PASSWORD' } }] })
    expect((await db.selectFrom('admin').select('passwordHash').executeTakeFirstOrThrow()).passwordHash).toBe(
      before.passwordHash
    )
    expect(await auditEventsFor(db, userAgent)).toEqual([])
  })
})

const CONFIRM = 'mutation ($password: String!) { confirmPassword(password: $password) }'

describe('Mutation.changePassword and what runs at the same time', () => {
  // ADR-031 left both open. The change is stopped at its first read of the session index: inside its transaction, after the
  // lock of the `admin` table and before anything is revoked.
  it('lets no login confirm the old password once it has begun to end sessions, even when the second sweep fails', async () => {
    const userAgent = uniqueUserAgent('change-password-login')
    const here = await service.login()
    await service.login()
    const before = await db.selectFrom('admin').select('passwordHash').executeTakeFirstOrThrow()
    let reads = 0
    let confirmation: Promise<unknown[]> | undefined
    let confirmedEarly: boolean | undefined

    beforeIndexRead = async () => {
      reads += 1
      // The first sweep reads the index twice: from the third read on it is the second sweep, which fails here.
      if (reads > 2) throw new Error('made-up failure of the second sweep')
      if (reads > 1) return

      // A login that compared the old password stores its session now, then reads the row again, as public authorization does.
      let done = false

      await service.login()
      confirmation = db
        .selectFrom('admin')
        .select('id')
        .where('passwordHash', '=', before.passwordHash)
        .execute()
        .then((rows) => {
          done = true

          return rows
        })
      await sleep(500)
      confirmedEarly = done
    }

    const response = await post(here.authorization, userAgent, CHANGE, { currentPassword: CURRENT, newPassword: NEW })

    // the other device, and the login above: the first sweep saw it, as it may not
    expect(await response.json()).toEqual({ data: { changePassword: { endedSessions: 2, signedOut: false } } })
    expect(confirmedEarly).toBe(false)
    // no row: a login whose session no sweep saw ends it itself
    await expect(confirmation).resolves.toEqual([])
    expect(service.reported.splice(0)).toHaveLength(1)
  })

  it('does not apply a change when everything was signed out while it ran', async () => {
    const userAgent = uniqueUserAgent('change-password-signed-out')
    const here = await service.login()
    const before = await db.selectFrom('admin').select('passwordHash').executeTakeFirstOrThrow()

    // What the logout service does for "sign out everywhere".
    beforeIndexRead = async () => {
      beforeIndexRead = undefined
      await service.run.cluster.del(here.accessKey)
      await revokeAllSessions(service.run.cluster, service.keys, '1')
    }

    const response = await post(here.authorization, userAgent, CHANGE, { currentPassword: CURRENT, newPassword: NEW })
    const answer = (await response.json()) as { errors: { extensions: { code: string } }[] }
    const after = await db.selectFrom('admin').select('passwordHash').executeTakeFirstOrThrow()

    expect(answer.errors.map((error) => error.extensions.code)).toEqual(['UNAUTHENTICATED'])
    expect(after.passwordHash).toBe(before.passwordHash)
    expect(await auditEventsFor(db, userAgent)).toEqual([])
    expect(service.reported).toEqual([])
  })
})

describe('Mutation.confirmPassword', () => {
  it('stamps the login for ten minutes, answers true and audits nothing', async () => {
    const userAgent = uniqueUserAgent('confirm-password')
    const { authorization, familyId } = await service.login()
    const check = service.keys.passwordCheck(familyId)

    // the login stamped the check already: start from none, so that what is read back is this call's
    await service.run.cluster.del(check)

    const before = Date.now()
    const response = await post(authorization, userAgent, CONFIRM, { password: CURRENT })
    const at = Number(await service.run.cluster.hGet(check, 'at'))

    expect(await response.json()).toEqual({ data: { confirmPassword: true } })
    expect(at).toBeGreaterThanOrEqual(before)
    expect(at).toBeLessThanOrEqual(Date.now())
    expect(await service.run.cluster.ttl(check)).toBeGreaterThan(590)
    expect(await service.run.cluster.ttl(check)).toBeLessThanOrEqual(600)
    expect(await auditEventsFor(db, userAgent)).toEqual([])
    expect(service.reported).toEqual([])
  })

  it('refuses a wrong password, audits the refusal with no password in it, and leaves no stamp', async () => {
    const userAgent = uniqueUserAgent('confirm-password-refused')
    const { authorization, familyId } = await service.login()
    const check = service.keys.passwordCheck(familyId)

    await service.run.cluster.del(check)

    const response = await post(authorization, userAgent, CONFIRM, { password: 'Another-Passw0rd!' })

    expect(await response.json()).toEqual({
      data: null,
      errors: [{ message: 'Invalid password', extensions: { code: 'INVALID_PASSWORD' } }]
    })
    expect(await service.run.cluster.hGet(check, 'at')).toBeNull()
    expect((await auditEventsFor(db, userAgent)).map((event) => [event.action, event.detail])).toEqual([
      ['password_confirm_refused', { reason: 'wrong_password' }]
    ])
  })

  it('answers RATE_LIMITED past ten attempts an hour for the login, before it looks at the password', async () => {
    const userAgent = uniqueUserAgent('confirm-password-limited')
    const { authorization, familyId } = await service.login()
    const key = service.keys.rateLimit('password-confirm', familyId)

    await service.run.cluster.del(service.keys.passwordCheck(familyId))
    await service.run.cluster.incrBy(key, 10)
    await service.run.cluster.expire(key, 3600)

    const response = await post(authorization, userAgent, CONFIRM, { password: CURRENT })

    expect(await response.json()).toMatchObject({ data: null, errors: [{ extensions: { code: 'RATE_LIMITED' } }] })
    expect(await service.run.cluster.hGet(service.keys.passwordCheck(familyId), 'at')).toBeNull()
    expect(await auditEventsFor(db, userAgent)).toEqual([])
  })
})
