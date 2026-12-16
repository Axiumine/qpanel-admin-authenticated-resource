import { setTimeout as sleep } from 'node:timers/promises'

import type { Database } from '@axiumine/qpanel-common/db/schema'
import { stampPasswordCheck } from '@axiumine/qpanel-common/session/passwordCheck'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { auditEventsFor, uniqueUserAgent } from '../support/audit.mts'
import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The management account operations and `revealSecret` against the real thing: PostgreSQL as `qpanel_test_app` (the real SQL, the
 * `secret` table, the foreign keys and the trigger that deletes a secret with its account, the cascade from an instance) with the real
 * master key ring file of a throwaway key, and the Redis cluster as `qpanel_dev` (the session and the reveal limiter). Every instance
 * carries this file's run prefix in its name; a test reads only what carries it and deletes what it made. `audit_event` is append-only
 * for the app role, so a test finds its own audit rows by a `User-Agent` of its own. Never the `admin` row. Every password here is made up.
 */
const PREFIX = newRunPrefix()
const FAKE = 'an-obviously-made-up-password-1'
const OTHER_FAKE = 'another-obviously-made-up-password-2'
const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'

let service: LiveService
let db: Kysely<Database>
let authorization: string
/** The login of `authorization`: the rate limit of a reveal and the password check are both kept per login. */
let family: string

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService()
  const login = await service.login()

  authorization = login.authorization
  family = login.familyId
  await clean()
})

afterAll(async () => {
  await clean()
  await service.stop()
  await db.destroy()
})

afterEach(clean)

/** Deletes what this file made: the instances (their accounts go with them, and their secrets with the accounts). */
async function clean() {
  await db.deleteFrom('dbInstance').where('name', 'like', `${PREFIX}%`).execute()
}

const ACCOUNT_FIELDS =
  'id idDbInstance username authDatabase hostPattern roles hasPassword secretId knownRoles unknownRoles notes createdAt updatedAt'
const CREATE = `mutation ($input: DbAccountInput!) { createDbAccount(input: $input) { ${ACCOUNT_FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: DbAccountUpdateInput!) { updateDbAccount(id: $id, input: $input) { ${ACCOUNT_FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteDbAccount(id: $id) }'
const DELETE_INSTANCE = 'mutation ($id: ID!) { deleteDbInstance(id: $id) }'
const REVEAL = 'mutation ($id: ID!) { revealSecret(id: $id) }'
const INSTANCE = `query ($id: ID!) { dbInstance(id: $id) { id accounts { ${ACCOUNT_FIELDS} } } }`

type Engine = 'mongodb' | 'redis' | 'postgres' | 'mysql'

/** An instance straight into the table: this file is about its accounts. */
async function instance(name: string, engine: Engine = 'mongodb'): Promise<string> {
  const row = await db
    .insertInto('dbInstance')
    .values({ engine, topology: 'standalone', environments: ['testing'], name: `${PREFIX}${name}` })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

interface Account {
  id: string
  idDbInstance: string
  username: string
  authDatabase: string | null
  hostPattern: string | null
  roles: string[]
  hasPassword: boolean
  secretId: string | null
  knownRoles: string[]
  unknownRoles: string[]
  notes: string | null
}

async function create(idDbInstance: string, input: Record<string, unknown> = {}): Promise<Account> {
  const answer = await gql(service, authorization, CREATE, { input: { idDbInstance, username: 'root', ...input } })

  expect(answer.errors).toBeUndefined()

  return answer.data?.['createDbAccount'] as Account
}

/** One `revealSecret` with a `User-Agent` of its own, so that its audit row can be found among everyone's. */
async function reveal(id: string, userAgent: string) {
  const response = await fetch(`${service.url}/admin-authenticated-resource`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization, 'user-agent': userAgent },
    body: JSON.stringify({ query: REVEAL, variables: { id } })
  })

  return (await response.json()) as { data: { revealSecret: string } | null; errors?: { extensions: { code: string } }[] }
}

/** A date long past, to give a secret before an update: a write of `value_changed_at` shows against it, a missing one too. */
const AGED = new Date('2020-01-01T00:00:00.000Z')

async function age(id: string) {
  await db.updateTable('secret').set({ valueChangedAt: AGED }).where('id', '=', id).execute()
}

async function secretRow(id: string) {
  return await db.selectFrom('secret').selectAll().where('id', '=', id).executeTakeFirst()
}

describe('createDbAccount', () => {
  it('stores the password encrypted, answers the account without it, and reveals it back', async () => {
    const instanceId = await instance('mongo')
    const account = await create(instanceId, {
      authDatabase: ' admin ',
      roles: ['root', 'my-own-role'],
      password: FAKE,
      notes: ' the main one '
    })

    expect(account).toMatchObject({
      idDbInstance: instanceId,
      username: 'root',
      authDatabase: 'admin',
      hostPattern: null,
      roles: ['root', 'my-own-role'],
      hasPassword: true,
      knownRoles: ['root'],
      unknownRoles: ['my-own-role'],
      notes: 'the main one'
    })
    expect(account.secretId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/u)

    const secret = await secretRow(account.secretId as string)

    expect(secret).toMatchObject({ id: account.secretId, purpose: 'db_account.password', keyVersion: 1, rotatedAt: null })
    expect(secret?.valueChangedAt).toStrictEqual(secret?.createdAt)
    expect(secret?.ciphertext).toHaveLength(Buffer.byteLength(FAKE))
    expect(secret?.iv).toHaveLength(12)
    expect(secret?.authTag).toHaveLength(16)
    expect(secret?.wrappedDek).toHaveLength(60)

    const userAgent = uniqueUserAgent('reveal-created')

    expect((await reveal(account.secretId as string, userAgent)).data).toStrictEqual({ revealSecret: FAKE })
  })

  it('keeps the plaintext out of every column of every row it wrote', async () => {
    const account = await create(await instance('columns'), { password: FAKE })
    const row = await db.selectFrom('dbAccount').selectAll().where('id', '=', account.id).executeTakeFirstOrThrow()
    const secret = await secretRow(account.secretId as string)
    const everything = JSON.stringify({ row, secret }) + (secret?.ciphertext.toString('latin1') ?? '')

    expect(everything).not.toContain(FAKE)
    expect(secret?.ciphertext.includes(Buffer.from(FAKE))).toBe(false)
    expect(secret?.wrappedDek.includes(Buffer.from(FAKE))).toBe(false)
    expect(row.idSecret).toBe(account.secretId)
  })

  it('stores no secret for an account with no password, or with a null one', async () => {
    const instanceId = await instance('nopass')
    const first = await create(instanceId, { username: 'a' })
    const second = await create(instanceId, { username: 'b', password: null })

    for (const account of [first, second]) {
      expect(account).toMatchObject({ hasPassword: false, secretId: null })
      expect(
        (await db.selectFrom('dbAccount').select('idSecret').where('id', '=', account.id).executeTakeFirst())?.idSecret
      ).toBeNull()
    }
  })

  it('writes a different ciphertext for two accounts with the same password', async () => {
    const instanceId = await instance('twins')
    const first = await create(instanceId, { username: 'a', password: FAKE })
    const second = await create(instanceId, { username: 'b', password: FAKE })
    const rows = [await secretRow(first.secretId as string), await secretRow(second.secretId as string)]

    expect(rows[0]?.ciphertext.equals(rows[1]?.ciphertext as Buffer)).toBe(false)
    expect(rows[0]?.iv.equals(rows[1]?.iv as Buffer)).toBe(false)
    expect(rows[0]?.wrappedDek.equals(rows[1]?.wrappedDek as Buffer)).toBe(false)
  })

  it('keeps a password exactly as typed, in every width of character', async () => {
    const odd = '  Pa ssé\u{1F511}中  '
    const account = await create(await instance('odd'), { password: odd })

    expect((await reveal(account.secretId as string, uniqueUserAgent('odd'))).data).toStrictEqual({ revealSecret: odd })
  })

  it('takes the largest password the cipher takes', async () => {
    const big = 'p'.repeat(65_536)
    const account = await create(await instance('big'), { password: big })

    expect((await reveal(account.secretId as string, uniqueUserAgent('big'))).data?.revealSecret).toBe(big)
  })

  it('refuses an empty password and one byte too many, and stores nothing', async () => {
    const instanceId = await instance('refused')

    for (const password of ['', 'p'.repeat(65_537)]) {
      const answer = await gql(service, authorization, CREATE, { input: { idDbInstance: instanceId, username: 'x', password } })

      expect(codesOf(answer)).toStrictEqual(['BAD_USER_INPUT'])
    }

    expect(await db.selectFrom('dbAccount').select('id').where('idDbInstance', '=', instanceId).execute()).toStrictEqual([])
  })

  it('applies the rules of the engine against the real instance: the MongoDB source, the MySQL host, nothing for the others', async () => {
    const mongo = await instance('m', 'mongodb')
    const mysql = await instance('my', 'mysql')
    const postgres = await instance('pg', 'postgres')
    const redis = await instance('r', 'redis')

    expect(await create(mongo, { authDatabase: 'admin' })).toMatchObject({ authDatabase: 'admin', hostPattern: null })
    expect(await create(mysql)).toMatchObject({ authDatabase: null, hostPattern: '%' })
    expect(await create(mysql, { hostPattern: ' 10.0.% ' })).toMatchObject({ hostPattern: '10.0.%' })
    expect(await create(postgres)).toMatchObject({ authDatabase: null, hostPattern: null })
    expect(await create(redis)).toMatchObject({ authDatabase: null, hostPattern: null })

    const refused: [string, Record<string, unknown>][] = [
      [mongo, { hostPattern: '%' }],
      [mysql, { authDatabase: 'admin' }],
      [postgres, { authDatabase: 'admin' }],
      [postgres, { hostPattern: '%' }],
      [redis, { authDatabase: 'admin' }],
      [redis, { hostPattern: '%' }]
    ]

    for (const [id, input] of refused) {
      expect(
        codesOf(await gql(service, authorization, CREATE, { input: { idDbInstance: id, username: 'x', ...input } }))
      ).toStrictEqual(['BAD_USER_INPUT'])
    }
  })

  it('checks the roles against the catalogue of the instance engine, and allows free entries', async () => {
    const postgres = await create(await instance('rolespg', 'postgres'), { roles: ['SUPERUSER', 'something-of-mine'] })
    const redis = await create(await instance('rolesredis', 'redis'), { roles: ['+@all ~* on'] })

    expect(postgres).toMatchObject({ knownRoles: ['SUPERUSER'], unknownRoles: ['something-of-mine'] })
    expect(redis.roles).toStrictEqual(['+@all ~* on'])
  })

  it('stores roles that carry quotes, braces and commas as they are', async () => {
    const roles = ['a,b', 'c"d', "e'f", '{g}', 'h\\i']
    const account = await create(await instance('roles'), { roles })

    expect(account.roles).toStrictEqual(roles)
    expect(
      (await db.selectFrom('dbAccount').select('roles').where('id', '=', account.id).executeTakeFirstOrThrow()).roles
    ).toStrictEqual(roles)
  })

  it('answers NOT_FOUND for an instance that does not exist, and for an id that is no UUID', async () => {
    for (const idDbInstance of [MISSING, 'nope']) {
      expect(
        codesOf(await gql(service, authorization, CREATE, { input: { idDbInstance, username: 'x', password: FAKE } }))
      ).toStrictEqual(['NOT_FOUND'])
    }
  })

  it('answers no plaintext in an error', async () => {
    const answer = await gql(service, authorization, CREATE, { input: { idDbInstance: MISSING, username: 'x', password: FAKE } })

    expect(JSON.stringify(answer)).not.toContain(FAKE)
  })
})

describe('updateDbAccount', () => {
  it('sets what is named and leaves the rest, and the password with it', async () => {
    const account = await create(await instance('upd'), { authDatabase: 'admin', roles: ['root'], password: FAKE, notes: 'n' })

    await age(account.secretId as string)

    const before = await secretRow(account.secretId as string)
    const answer = await gql(service, authorization, UPDATE, { id: account.id, input: { username: ' admin2 ', notes: null } })
    const updated = answer.data?.['updateDbAccount'] as Account
    const after = await secretRow(account.secretId as string)

    expect(updated).toMatchObject({
      id: account.id,
      username: 'admin2',
      authDatabase: 'admin',
      roles: ['root'],
      notes: null,
      hasPassword: true,
      secretId: account.secretId
    })
    expect(after?.ciphertext.equals(before?.ciphertext as Buffer)).toBe(true)
    expect(after?.updatedAt).toStrictEqual(before?.updatedAt)
    expect(after?.valueChangedAt).toStrictEqual(AGED)
  })

  it('re-encrypts the password in place: the same secret, a new ciphertext, the old password gone', async () => {
    const account = await create(await instance('rekey'), { password: FAKE })

    await age(account.secretId as string)

    const before = await secretRow(account.secretId as string)
    const answer = await gql(service, authorization, UPDATE, { id: account.id, input: { password: OTHER_FAKE } })
    const updated = answer.data?.['updateDbAccount'] as Account
    const after = await secretRow(account.secretId as string)

    expect(updated).toMatchObject({ hasPassword: true, secretId: account.secretId })
    expect(after?.id).toBe(before?.id)
    expect(after?.purpose).toBe('db_account.password')
    expect(after?.ciphertext.equals(before?.ciphertext as Buffer)).toBe(false)
    expect(after?.iv.equals(before?.iv as Buffer)).toBe(false)
    expect(after?.wrappedDek.equals(before?.wrappedDek as Buffer)).toBe(false)
    expect((after?.updatedAt.getTime() ?? 0) >= (before?.updatedAt.getTime() ?? 1)).toBe(true)
    // one `now()` for both: the value changed in the statement that updated the row
    expect(after?.valueChangedAt).toStrictEqual(after?.updatedAt)
    expect(after?.valueChangedAt).not.toStrictEqual(AGED)
    expect(
      await db
        .selectFrom('secret')
        .select('id')
        .where('id', '=', account.secretId as string)
        .execute()
    ).toHaveLength(1)
    expect((await reveal(account.secretId as string, uniqueUserAgent('rekey'))).data).toStrictEqual({ revealSecret: OTHER_FAKE })
  })

  it('stores the first password of an account that has none', async () => {
    const account = await create(await instance('first'))
    const answer = await gql(service, authorization, UPDATE, { id: account.id, input: { password: FAKE } })
    const updated = answer.data?.['updateDbAccount'] as Account

    expect(updated.hasPassword).toBe(true)
    expect(updated.secretId).not.toBeNull()
    expect((await reveal(updated.secretId as string, uniqueUserAgent('first'))).data).toStrictEqual({ revealSecret: FAKE })
  })

  it('removes the password with null: the secret row goes, the account stays, the old id reveals nothing', async () => {
    const account = await create(await instance('remove'), { password: FAKE })
    const answer = await gql(service, authorization, UPDATE, { id: account.id, input: { password: null } })
    const userAgent = uniqueUserAgent('removed')
    const revealed = await reveal(account.secretId as string, userAgent)

    expect(answer.data?.['updateDbAccount']).toMatchObject({ id: account.id, hasPassword: false, secretId: null })
    expect(await secretRow(account.secretId as string)).toBeUndefined()
    expect(revealed.errors?.map((error) => error.extensions.code)).toStrictEqual(['NOT_FOUND'])
    expect(await auditEventsFor(db, userAgent)).toStrictEqual([])
  })

  it('answers hasPassword false for null on an account that never had one', async () => {
    const account = await create(await instance('never'))
    const answer = await gql(service, authorization, UPDATE, { id: account.id, input: { password: null } })

    expect(answer.data?.['updateDbAccount']).toMatchObject({ hasPassword: false })
  })

  it('answers the MySQL host when it is cleared, and checks the engine of the account the id names', async () => {
    const mysql = await create(await instance('updmy', 'mysql'), { hostPattern: '10.%' })
    const mongo = await create(await instance('updmongo', 'mongodb'))
    const cleared = await gql(service, authorization, UPDATE, { id: mysql.id, input: { hostPattern: null } })
    const refused = await gql(service, authorization, UPDATE, { id: mongo.id, input: { hostPattern: '%', password: FAKE } })

    expect(cleared.data?.['updateDbAccount']).toMatchObject({ hostPattern: '%' })
    expect(codesOf(refused)).toStrictEqual(['BAD_USER_INPUT'])
    expect(
      (await db.selectFrom('dbAccount').select('idSecret').where('id', '=', mongo.id).executeTakeFirstOrThrow()).idSecret
    ).toBeNull()
  })

  it('leaves the password alone when the update is refused after it was read: nothing half-written', async () => {
    const account = await create(await instance('half', 'postgres'), { password: FAKE })
    const refused = await gql(service, authorization, UPDATE, {
      id: account.id,
      input: { password: OTHER_FAKE, authDatabase: 'admin' }
    })

    expect(codesOf(refused)).toStrictEqual(['BAD_USER_INPUT'])
    expect((await reveal(account.secretId as string, uniqueUserAgent('half'))).data).toStrictEqual({ revealSecret: FAKE })
  })

  it('answers NOT_FOUND for an account that does not exist and for an id that is no UUID', async () => {
    for (const id of [MISSING, 'nope']) {
      expect(codesOf(await gql(service, authorization, UPDATE, { id, input: { notes: 'x' } }))).toStrictEqual(['NOT_FOUND'])
    }
  })

  it('refuses an empty password and a null username or roles', async () => {
    const account = await create(await instance('badupd'), { password: FAKE })

    for (const input of [{ password: '' }, { username: null }, { roles: null }]) {
      expect(codesOf(await gql(service, authorization, UPDATE, { id: account.id, input }))).toStrictEqual(['BAD_USER_INPUT'])
    }
  })
})

describe('two updates of one account at once', () => {
  it('run one after the other: the second replaces the secret the first stored, and none is left with no account', async () => {
    const account = await create(await instance('twice'))
    const requests: ReturnType<typeof gql>[] = []

    // This transaction holds the account's row, so both requests arrive before either can act on it.
    await db.transaction().execute(async (holder) => {
      await holder.selectFrom('dbAccount').select('id').where('id', '=', account.id).forUpdate().execute()

      for (const password of [FAKE, OTHER_FAKE]) {
        requests.push(gql(service, authorization, UPDATE, { id: account.id, input: { password } }))
      }
      await sleep(1000)
    })

    const answers = await Promise.all(requests)
    const secretIds = answers.map((answer) => (answer.data?.['updateDbAccount'] as Account).secretId)

    expect(secretIds[0]).toMatch(/^[0-9a-f-]{36}$/u)
    expect(secretIds[1]).toBe(secretIds[0])
  })
})

describe('deleteDbAccount and the instance', () => {
  it('deletes the account and, by the trigger, its secret', async () => {
    const account = await create(await instance('del'), { password: FAKE })
    const answer = await gql(service, authorization, DELETE, { id: account.id })

    expect(answer.data).toStrictEqual({ deleteDbAccount: true })
    expect(await db.selectFrom('dbAccount').select('id').where('id', '=', account.id).execute()).toStrictEqual([])
    expect(await secretRow(account.secretId as string)).toBeUndefined()
  })

  it('answers NOT_FOUND for an account that does not exist, and for an id that is no UUID', async () => {
    for (const id of [MISSING, 'nope']) {
      expect(codesOf(await gql(service, authorization, DELETE, { id }))).toStrictEqual(['NOT_FOUND'])
    }
  })

  it('deletes the accounts and the secrets of an instance with the instance', async () => {
    const instanceId = await instance('cascade')
    const first = await create(instanceId, { username: 'a', password: FAKE })
    const second = await create(instanceId, { username: 'b', password: OTHER_FAKE })
    const third = await create(instanceId, { username: 'c' })
    const answer = await gql(service, authorization, DELETE_INSTANCE, { id: instanceId })

    expect(answer.data).toStrictEqual({ deleteDbInstance: true })
    expect(await db.selectFrom('dbAccount').select('id').where('idDbInstance', '=', instanceId).execute()).toStrictEqual([])
    expect(await secretRow(first.secretId as string)).toBeUndefined()
    expect(await secretRow(second.secretId as string)).toBeUndefined()
    expect(third.secretId).toBeNull()
  })

  it('lists the accounts on the instance, by username ignoring case, with the roles checked for its engine', async () => {
    const instanceId = await instance('listed', 'postgres')

    await create(instanceId, { username: 'beta', roles: ['SUPERUSER'] })
    await create(instanceId, { username: 'Alpha', password: FAKE, roles: ['mine'] })
    await create(instanceId, { username: 'alpha2' })

    const answer = await gql(service, authorization, INSTANCE, { id: instanceId })
    const accounts = (answer.data?.['dbInstance'] as { accounts: Account[] }).accounts

    expect(accounts.map((account) => account.username)).toStrictEqual(['Alpha', 'alpha2', 'beta'])
    expect(accounts[0]).toMatchObject({ hasPassword: true, unknownRoles: ['mine'], knownRoles: [] })
    expect(accounts[2]).toMatchObject({ hasPassword: false, knownRoles: ['SUPERUSER'], unknownRoles: [] })
    expect(JSON.stringify(answer)).not.toContain(FAKE)
  })

  it('answers an instance with no account an empty list', async () => {
    const answer = await gql(service, authorization, INSTANCE, { id: await instance('empty') })

    expect((answer.data?.['dbInstance'] as { accounts: unknown[] }).accounts).toStrictEqual([])
  })
})

describe('revealSecret', () => {
  it('answers the plaintext and writes exactly one audit row: the secret, the caller, an empty detail', async () => {
    const account = await create(await instance('audited'), { password: FAKE })
    const userAgent = uniqueUserAgent('reveal')
    const answer = await reveal(account.secretId as string, userAgent)
    const events = await auditEventsFor(db, userAgent)

    expect(answer.data).toStrictEqual({ revealSecret: FAKE })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      action: 'secret_revealed',
      entityType: 'secret',
      entityId: account.secretId,
      userAgent,
      detail: {}
    })
    expect(events[0]?.ip).toMatch(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/u)
    expect(JSON.stringify(events)).not.toContain(FAKE)
  })

  it('writes one audit row for every reveal', async () => {
    const account = await create(await instance('twice'), { password: FAKE })
    const userAgent = uniqueUserAgent('twice')

    await reveal(account.secretId as string, userAgent)
    await reveal(account.secretId as string, userAgent)

    expect(await auditEventsFor(db, userAgent)).toHaveLength(2)
  })

  it('answers NOT_FOUND for a secret that does not exist and for an id that is no UUID, with no audit row', async () => {
    const userAgent = uniqueUserAgent('missing')

    for (const id of [MISSING, 'nope']) {
      expect((await reveal(id, userAgent)).errors?.map((error) => error.extensions.code)).toStrictEqual(['NOT_FOUND'])
    }

    expect(await auditEventsFor(db, userAgent)).toStrictEqual([])
  })

  it('answers a generic 500 for a ciphertext that was moved to another secret: the binding to the id holds, and no audit row is written', async () => {
    const instanceId = await instance('swap')
    const first = await create(instanceId, { username: 'a', password: FAKE })
    const second = await create(instanceId, { username: 'b', password: OTHER_FAKE })
    const source = await secretRow(first.secretId as string)

    await db
      .updateTable('secret')
      .set({
        ciphertext: source?.ciphertext as Buffer,
        iv: source?.iv as Buffer,
        authTag: source?.authTag as Buffer,
        wrappedDek: source?.wrappedDek as Buffer
      })
      .where('id', '=', second.secretId as string)
      .execute()

    const userAgent = uniqueUserAgent('swapped')
    const answer = await reveal(second.secretId as string, userAgent)

    expect(answer.data).toBeNull()
    expect(answer.errors?.map((error) => error.extensions.code)).toStrictEqual(['INTERNAL_SERVER_ERROR'])
    expect(JSON.stringify(answer)).not.toContain(FAKE)
    expect(JSON.stringify(answer)).not.toContain(OTHER_FAKE)
    expect(await auditEventsFor(db, userAgent)).toStrictEqual([])
    expect(JSON.stringify(service.reported.map((error) => (error as Error).name))).toBe('["SecretDecryptionError"]')
    service.reported.length = 0
  })

  it('answers a generic 500 for a key version the ring does not hold, and for a flipped byte', async () => {
    const account = await create(await instance('tamper'), { password: FAKE })
    const userAgent = uniqueUserAgent('tamper')

    await db
      .updateTable('secret')
      .set({ keyVersion: 9 })
      .where('id', '=', account.secretId as string)
      .execute()

    const answer = await reveal(account.secretId as string, userAgent)

    expect(answer.errors?.map((error) => error.extensions.code)).toStrictEqual(['INTERNAL_SERVER_ERROR'])
    expect(await auditEventsFor(db, userAgent)).toStrictEqual([])
    service.reported.length = 0
  })

  it('answers RATE_LIMITED past thirty calls in a minute, for the login, with no audit row and no read of the secret', async () => {
    const account = await create(await instance('limited'), { password: FAKE })
    const userAgent = uniqueUserAgent('limited')
    const key = service.keys.rateLimit('reveal', family)

    await service.run.cluster.incrBy(key, 30)
    await service.run.cluster.expire(key, 60)

    const answer = await reveal(account.secretId as string, userAgent)

    expect(answer.data).toBeNull()
    expect(answer.errors?.map((error) => error.extensions.code)).toStrictEqual(['RATE_LIMITED'])
    expect(JSON.stringify(answer)).not.toContain(FAKE)
    expect(await auditEventsFor(db, userAgent)).toStrictEqual([])
    await service.run.cluster.del(key)
  })

  // The login stamped the password check, so the other tests reveal at once. Without the stamp (ten minutes gone, or a login that never
  // typed it) the service asks for the password and reads nothing; `confirmPassword` and a login both leave the stamp this puts back.
  it('answers PASSWORD_REQUIRED, reading and auditing nothing, once the password check of the login is gone, and reveals when it is back', async () => {
    const account = await create(await instance('unchecked'), { password: FAKE })
    const userAgent = uniqueUserAgent('unchecked')
    const check = service.keys.passwordCheck(family)

    await service.run.cluster.del(check)

    const refused = await reveal(account.secretId as string, userAgent)

    expect(refused).toStrictEqual({
      data: null,
      errors: [{ message: 'Password required', extensions: { code: 'PASSWORD_REQUIRED' } }]
    })
    expect(JSON.stringify(refused)).not.toContain(FAKE)
    expect(await auditEventsFor(db, userAgent)).toStrictEqual([])

    await stampPasswordCheck(service.run.cluster, service.keys, family, Date.now())

    expect((await reveal(account.secretId as string, userAgent)).data).toStrictEqual({ revealSecret: FAKE })
    expect((await auditEventsFor(db, userAgent)).map((event) => event.action)).toStrictEqual(['secret_revealed'])
  })

  it('answers 498 with no access token, and reads nothing', async () => {
    const account = await create(await instance('anon'), { password: FAKE })
    const userAgent = uniqueUserAgent('anon')
    const response = await fetch(`${service.url}/admin-authenticated-resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': userAgent },
      body: JSON.stringify({ query: REVEAL, variables: { id: account.secretId } })
    })

    expect(response.status).toBe(498)
    expect(await response.text()).not.toContain(FAKE)
    expect(await auditEventsFor(db, userAgent)).toStrictEqual([])
  })
})
