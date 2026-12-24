import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { errorCodes, expectNoPlaintext, FAKE, OTHER_FAKE, RING, sent, shape } from '../support/vault.mts'

/**
 * The management account operations over the real Koa and Apollo stack, a fake PostgreSQL and a throwaway master key ring: the SQL
 * each one sends, the order of the statements and the transactions around them, what is written for each password case, the rules the
 * instance's engine puts on a field, and that no plaintext, key or ciphertext reaches a response or an error.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

const INSTANCE = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const ACCOUNT = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
const SECRET = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003'
const NEW_SECRET = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0004'
const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0009'
const CREATED = new Date('2026-11-28T10:00:00.123Z')
const UPDATED = new Date('2026-11-28T11:30:00.456Z')

function accountRow(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ACCOUNT,
    id_db_instance: INSTANCE,
    username: 'root',
    auth_database: 'admin',
    host_pattern: null,
    roles: ['root', 'my-own-role'],
    id_secret: SECRET,
    notes: 'n',
    created_at: CREATED,
    updated_at: UPDATED,
    ...extra
  }
}

const INSTANCE_ENGINE = /^select "engine" from "qpanel"."db_instance" where "id" = \$1$/u
const NEW_ID = /^select uuidv7\(\) as "id"$/u
const INSERT_SECRET = /^insert into "qpanel"."secret" /u
const INSERT_ACCOUNT = /^insert into "qpanel"."db_account" /u
const CURRENT = /^select "qpanel"."db_account"."id_secret", "qpanel"."db_instance"."engine" from /u
const UPDATE_SECRET = /^update "qpanel"."secret" /u
const UPDATE_ACCOUNT = /^update "qpanel"."db_account" /u
const DELETE_SECRET = /^delete from "qpanel"."secret" /u
const DELETE_ACCOUNT = /^delete from "qpanel"."db_account" /u

interface Scene {
  /** The engine of the instance the account is on. */
  readonly engine?: 'mongodb' | 'redis' | 'postgres' | 'mysql'
  /** What the row of the account says about its secret (`null`: none). */
  readonly idSecret?: string | null
  /** The row the insert and the update answer. */
  readonly row?: Record<string, unknown>
  readonly instance?: boolean
  readonly account?: boolean
  readonly failsOn?: RegExp
  readonly failure?: unknown
}

/** The service over fakes, answering what each statement of a scene needs. */
async function start(scene: Scene = {}): Promise<TestApp> {
  const engine = scene.engine ?? 'mongodb'
  const idSecret = scene.idSecret === undefined ? SECRET : scene.idSecret

  running = await startTestApp({
    masterKeyRing: RING,
    db: {
      ...(scene.failsOn === undefined ? {} : { failsOn: scene.failsOn }),
      ...(scene.failure === undefined ? {} : { failure: scene.failure }),
      rows: (sql) => {
        if (INSTANCE_ENGINE.test(sql)) return scene.instance === false ? [] : [{ engine }]
        if (NEW_ID.test(sql)) return [{ id: NEW_SECRET }]
        if (CURRENT.test(sql)) return scene.account === false ? [] : [{ id_secret: idSecret, engine }]
        if (INSERT_ACCOUNT.test(sql) || UPDATE_ACCOUNT.test(sql)) return [scene.row ?? accountRow({ id_secret: idSecret })]
        if (UPDATE_SECRET.test(sql)) return [{ id: SECRET }]
        if (DELETE_ACCOUNT.test(sql)) return scene.account === false ? [] : [{ id: ACCOUNT }]
        if (/^select \* from "qpanel"."db_account" /u.test(sql)) return [accountRow()]

        return []
      }
    }
  })

  return running
}

const FIELDS = `id idDbInstance username authDatabase hostPattern roles hasPassword secretId knownRoles unknownRoles notes createdAt updatedAt`
const CREATE = `mutation ($input: DbAccountInput!) { createDbAccount(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: DbAccountUpdateInput!) { updateDbAccount(id: $id, input: $input) { ${FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteDbAccount(id: $id) }'

const create = (app: TestApp, input: Record<string, unknown>) =>
  app.post({ query: CREATE, variables: { input: { idDbInstance: INSTANCE, username: 'root', ...input } } })
const update = (app: TestApp, input: Record<string, unknown>, id = ACCOUNT) =>
  app.post({ query: UPDATE, variables: { id, input } })

/** `select db_instance`, `insert secret`: the verb and the table of every statement, to compare the order of what was sent. */
function steps(app: TestApp): string[] {
  return app.fakeDb.statements.map((sql) => {
    const table = /(?:from|into|update) "qpanel"\."(\w+)"/u.exec(sql)?.[1]

    return sql.startsWith('select uuidv7') ? 'select uuidv7' : `${sql.split(' ')[0]} ${table}`
  })
}

const ANSWER = {
  id: ACCOUNT,
  idDbInstance: INSTANCE,
  username: 'root',
  authDatabase: 'admin',
  hostPattern: null,
  roles: ['root', 'my-own-role'],
  hasPassword: true,
  secretId: SECRET,
  knownRoles: ['root'],
  unknownRoles: ['my-own-role'],
  notes: 'n',
  createdAt: '2026-11-28T10:00:00.123Z',
  updatedAt: '2026-11-28T11:30:00.456Z'
}

describe('createDbAccount', () => {
  it('stores the account and its encrypted password in one transaction, and answers the account without the password', async () => {
    const app = await start({ row: accountRow({ id_secret: NEW_SECRET }) })
    const response = await create(app, { authDatabase: 'admin', roles: ['root', 'my-own-role'], password: FAKE, notes: 'n' })

    expect(response.json()).toStrictEqual({ data: { createDbAccount: { ...ANSWER, secretId: NEW_SECRET } } })
    expect(steps(app)).toStrictEqual(['select db_instance', 'select uuidv7', 'insert secret', 'insert db_account'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'commit'])
    expectNoPlaintext(app, response, FAKE)
  })

  it('looks the instance up by its id, before it opens the transaction', async () => {
    const app = await start({ row: accountRow({ id_secret: NEW_SECRET }) })

    await create(app, { password: FAKE })

    expect(app.fakeDb.queries[0]).toStrictEqual({
      sql: 'select "engine" from "qpanel"."db_instance" where "id" = $1',
      parameters: [INSTANCE]
    })
  })

  it('binds the ciphertext to the id the database chose, the purpose and the key version of the ring, and points the account at it', async () => {
    const app = await start({ row: accountRow({ id_secret: NEW_SECRET }) })

    await create(app, { authDatabase: 'admin', roles: ['root'], password: FAKE })

    const secret = sent(app, INSERT_SECRET)
    const account = sent(app, INSERT_ACCOUNT)

    expect(secret.sql).toBe(
      'insert into "qpanel"."secret" ("id", "purpose", "ciphertext", "iv", "auth_tag", "wrapped_dek", "key_version", "value_changed_at") values ($1, $2, $3, $4, $5, $6, $7, now())'
    )
    // the ciphertext of a stream cipher is as long as the plaintext; the data key is wrapped with its own IV and tag (12 + 32 + 16)
    expect(shape(secret.parameters)).toStrictEqual([
      NEW_SECRET,
      'db_account.password',
      `bytes:${Buffer.byteLength(FAKE)}`,
      'bytes:12',
      'bytes:16',
      'bytes:60',
      3
    ])
    expect(account.sql).toBe(
      'insert into "qpanel"."db_account" ("auth_database", "roles", "username", "host_pattern", "id_db_instance", "id_secret") values ($1, $2, $3, $4, $5, $6) returning *'
    )
    expect(account.parameters).toStrictEqual(['admin', ['root'], 'root', null, INSTANCE, NEW_SECRET])
  })

  it('asks the database for the secret id first and never makes one itself', async () => {
    const app = await start({ row: accountRow({ id_secret: NEW_SECRET }) })

    await create(app, { password: FAKE })

    expect(app.fakeDb.queries.find((query) => NEW_ID.test(query.sql))).toStrictEqual({
      sql: 'select uuidv7() as "id"',
      parameters: []
    })
  })

  it('writes a different ciphertext, IV and wrapped key for the same password every time', async () => {
    const app = await start({ row: accountRow({ id_secret: NEW_SECRET }) })

    await create(app, { password: FAKE })
    await create(app, { password: FAKE })

    const [first, second] = app.fakeDb.queries.filter((query) => INSERT_SECRET.test(query.sql)).map((query) => query.parameters)

    for (const index of [2, 3, 5]) expect((first?.[index] as Buffer).equals(second?.[index] as Buffer)).toBe(false)
  })

  it.each([
    ['none', {}],
    ['a null one', { password: null }]
  ])('stores no secret when the password is %s, and points nowhere', async (_label, input) => {
    const app = await start({ row: accountRow({ id_secret: null }) })
    const response = await create(app, input)

    expect(response.json()).toMatchObject({ data: { createDbAccount: { hasPassword: false, secretId: null } } })
    expect(steps(app)).toStrictEqual(['select db_instance', 'insert db_account'])
    expect(sent(app, INSERT_ACCOUNT).parameters).toStrictEqual(['root', null, INSTANCE, null])
    expect(sent(app, INSERT_ACCOUNT).sql).toContain('"id_secret"')
  })

  it('writes only the fields it was given, and the engine rule for the host', async () => {
    const app = await start({ engine: 'postgres', row: accountRow({ id_secret: null, auth_database: null }) })

    await create(app, { username: ' app ' })

    expect(sent(app, INSERT_ACCOUNT).sql).toBe(
      'insert into "qpanel"."db_account" ("username", "host_pattern", "id_db_instance", "id_secret") values ($1, $2, $3, $4) returning *'
    )
    expect(sent(app, INSERT_ACCOUNT).parameters).toStrictEqual(['app', null, INSTANCE, null])
  })

  it('gives a MySQL account the % host when none is named, and keeps the one that is', async () => {
    const app = await start({ engine: 'mysql', row: accountRow({ id_secret: null, auth_database: null, host_pattern: '%' }) })

    await create(app, {})
    await create(app, { hostPattern: '10.0.%' })

    const [first, second] = app.fakeDb.queries.filter((query) => INSERT_ACCOUNT.test(query.sql))

    expect(first?.parameters).toStrictEqual(['root', '%', INSTANCE, null])
    expect(second?.parameters).toStrictEqual(['10.0.%', 'root', INSTANCE, null])
  })

  it('answers NOT_FOUND for an instance that does not exist, and writes nothing', async () => {
    const app = await start({ instance: false })
    const response = await create(app, { password: FAKE })

    expect(errorCodes(response)).toStrictEqual(['NOT_FOUND'])
    expect(steps(app)).toStrictEqual(['select db_instance'])
    expect(app.fakeDb.transactions).toStrictEqual([])
    expectNoPlaintext(app, response, FAKE)
  })

  it('answers NOT_FOUND for an instance id that is no UUID, without a statement', async () => {
    const app = await start()
    const response = await app.post({ query: CREATE, variables: { input: { idDbInstance: 'nope', username: 'root' } } })

    expect(errorCodes(response)).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it.each([
    ['an empty password', { password: '' }],
    ['a password over the limit', { password: 'a'.repeat(65_537) }],
    ['a blank username', { username: '  ' }],
    ['null roles', { roles: null }],
    ['a role that is blank', { roles: [' '] }],
    ['a host pattern with a quote', { hostPattern: "a'b" }],
    ['an authDatabase over 64 characters', { authDatabase: 'd'.repeat(65) }]
  ])('answers BAD_USER_INPUT for %s, before a statement is sent', async (_label, input) => {
    const app = await start()
    const response = await create(app, input)

    expect(errorCodes(response)).toStrictEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it.each([
    ['an authDatabase on a PostgreSQL instance', 'postgres', { authDatabase: 'admin' }],
    ['an authDatabase on a MySQL instance', 'mysql', { authDatabase: 'admin' }],
    ['an authDatabase on a Redis instance', 'redis', { authDatabase: 'admin' }],
    ['a hostPattern on a MongoDB instance', 'mongodb', { hostPattern: '%' }],
    ['a hostPattern on a PostgreSQL instance', 'postgres', { hostPattern: '%' }]
  ] as const)(
    'answers BAD_USER_INPUT for %s, after reading the engine and before opening a transaction',
    async (_label, engine, input) => {
      const app = await start({ engine })
      const response = await create(app, { password: FAKE, ...input })

      expect(errorCodes(response)).toStrictEqual(['BAD_USER_INPUT'])
      expect(steps(app)).toStrictEqual(['select db_instance'])
      expect(app.fakeDb.transactions).toStrictEqual([])
      expectNoPlaintext(app, response, FAKE)
    }
  )

  it('rolls the secret back with the account when the account cannot be written', async () => {
    const app = await start({ failsOn: INSERT_ACCOUNT, failure: Object.assign(new Error('fk'), { code: '23503' }) })
    const response = await create(app, { password: FAKE })

    expect(errorCodes(response)).toStrictEqual(['CONFLICT'])
    expect(steps(app)).toStrictEqual(['select db_instance', 'select uuidv7', 'insert secret', 'insert db_account'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    expectNoPlaintext(app, response, FAKE)
  })

  it('answers a generic 500 when the secret cannot be written, reports the error by name and leaves the plaintext out of both', async () => {
    const app = await start({ failsOn: INSERT_SECRET })
    const response = await create(app, { password: FAKE })

    expect(errorCodes(response)).toStrictEqual(['INTERNAL_SERVER_ERROR'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    expect(app.reported).toHaveLength(1)
    expectNoPlaintext(app, response, FAKE)
  })
})

describe('updateDbAccount', () => {
  it('sets only what is named, and the update time, and leaves the password alone when none is named', async () => {
    const app = await start()
    const response = await update(app, { username: 'admin2', notes: null })

    expect(response.json()).toStrictEqual({ data: { updateDbAccount: ANSWER } })
    expect(steps(app)).toStrictEqual(['select db_account', 'update db_account'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'commit'])
    expect(sent(app, UPDATE_ACCOUNT)).toStrictEqual({
      sql: 'update "qpanel"."db_account" set "notes" = $1, "username" = $2, "updated_at" = now() where "id" = $3 returning *',
      parameters: [null, 'admin2', ACCOUNT]
    })
  })

  it('reads the account and the engine of its instance in one statement, inside the transaction, locking the account', async () => {
    const app = await start()

    await update(app, {})

    expect(app.fakeDb.queries[0]).toStrictEqual({
      sql: 'select "qpanel"."db_account"."id_secret", "qpanel"."db_instance"."engine" from "qpanel"."db_account" inner join "qpanel"."db_instance" on "qpanel"."db_instance"."id" = "qpanel"."db_account"."id_db_instance" where "qpanel"."db_account"."id" = $1 for update of "db_account"',
      parameters: [ACCOUNT]
    })
  })

  it('touches the update time even for an input that names nothing', async () => {
    const app = await start()

    await update(app, {})

    expect(sent(app, UPDATE_ACCOUNT)).toStrictEqual({
      sql: 'update "qpanel"."db_account" set "updated_at" = now() where "id" = $1 returning *',
      parameters: [ACCOUNT]
    })
  })

  it('replaces the roles, the authDatabase and the notes it is given', async () => {
    const app = await start()

    await update(app, { roles: ['a', 'b'], authDatabase: ' db ', notes: ' x ' })

    expect(sent(app, UPDATE_ACCOUNT).parameters).toStrictEqual(['db', ['a', 'b'], 'x', ACCOUNT])
  })

  it('re-encrypts the password IN PLACE when the account has one: the same secret, a new ciphertext, the pointer untouched', async () => {
    const app = await start()
    const response = await update(app, { password: OTHER_FAKE })

    expect(steps(app)).toStrictEqual(['select db_account', 'update secret', 'update db_account'])
    expect(sent(app, UPDATE_SECRET).sql).toBe(
      'update "qpanel"."secret" set "ciphertext" = $1, "iv" = $2, "auth_tag" = $3, "wrapped_dek" = $4, "key_version" = $5, "value_changed_at" = now(), "updated_at" = now() where "id" = $6 returning "id"'
    )
    expect(shape(sent(app, UPDATE_SECRET).parameters)).toStrictEqual([
      `bytes:${Buffer.byteLength(OTHER_FAKE)}`,
      'bytes:12',
      'bytes:16',
      'bytes:60',
      3,
      SECRET
    ])
    expect(sent(app, UPDATE_ACCOUNT).sql).toBe(
      'update "qpanel"."db_account" set "updated_at" = now() where "id" = $1 returning *'
    )
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'commit'])
    expectNoPlaintext(app, response, OTHER_FAKE)
  })

  it('stores the first password of an account that has none: a new secret, the pointer set to it', async () => {
    const app = await start({ idSecret: null, row: accountRow({ id_secret: NEW_SECRET }) })
    const response = await update(app, { password: FAKE })

    expect(response.json()).toMatchObject({ data: { updateDbAccount: { hasPassword: true, secretId: NEW_SECRET } } })
    expect(steps(app)).toStrictEqual(['select db_account', 'select uuidv7', 'insert secret', 'update db_account'])
    expect(shape(sent(app, INSERT_SECRET).parameters)).toStrictEqual([
      NEW_SECRET,
      'db_account.password',
      `bytes:${Buffer.byteLength(FAKE)}`,
      'bytes:12',
      'bytes:16',
      'bytes:60',
      3
    ])
    expect(sent(app, UPDATE_ACCOUNT)).toStrictEqual({
      sql: 'update "qpanel"."db_account" set "id_secret" = $1, "updated_at" = now() where "id" = $2 returning *',
      parameters: [NEW_SECRET, ACCOUNT]
    })
    expectNoPlaintext(app, response, FAKE)
  })

  it('removes the password with null: the account stops pointing at the secret, and only then is the secret deleted', async () => {
    const app = await start({ row: accountRow({ id_secret: null }) })
    const response = await update(app, { password: null })

    expect(response.json()).toMatchObject({ data: { updateDbAccount: { hasPassword: false, secretId: null } } })
    expect(steps(app)).toStrictEqual(['select db_account', 'update db_account', 'delete secret'])
    expect(sent(app, UPDATE_ACCOUNT)).toStrictEqual({
      sql: 'update "qpanel"."db_account" set "id_secret" = $1, "updated_at" = now() where "id" = $2 returning *',
      parameters: [null, ACCOUNT]
    })
    expect(sent(app, DELETE_SECRET)).toStrictEqual({
      sql: 'delete from "qpanel"."secret" where "id" = $1',
      parameters: [SECRET]
    })
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'commit'])
  })

  it('removes nothing when null is sent for an account that has no password', async () => {
    const app = await start({ idSecret: null, row: accountRow({ id_secret: null }) })

    await update(app, { password: null })

    expect(steps(app)).toStrictEqual(['select db_account', 'update db_account'])
    expect(sent(app, UPDATE_ACCOUNT).sql).toBe(
      'update "qpanel"."db_account" set "updated_at" = now() where "id" = $1 returning *'
    )
  })

  it('touches no secret when the password is not named', async () => {
    const app = await start()

    await update(app, { roles: ['x'] })

    expect(steps(app)).toStrictEqual(['select db_account', 'update db_account'])
  })

  it('gives a MySQL account the % host when it is cleared, and checks the engine of the stored instance', async () => {
    const app = await start({ engine: 'mysql', row: accountRow({ auth_database: null, host_pattern: '%' }) })

    await update(app, { hostPattern: null })

    expect(sent(app, UPDATE_ACCOUNT).parameters).toStrictEqual(['%', ACCOUNT])
  })

  it('leaves the host alone on a MySQL account when none is named', async () => {
    const app = await start({ engine: 'mysql' })

    await update(app, { notes: 'x' })

    expect(sent(app, UPDATE_ACCOUNT).sql).toBe(
      'update "qpanel"."db_account" set "notes" = $1, "updated_at" = now() where "id" = $2 returning *'
    )
  })

  it.each([
    ['an authDatabase on a PostgreSQL account', 'postgres', { authDatabase: 'admin' }],
    ['an authDatabase on a MySQL account', 'mysql', { authDatabase: 'admin' }],
    ['a hostPattern on a MongoDB account', 'mongodb', { hostPattern: '%' }],
    ['a hostPattern on a Redis account', 'redis', { hostPattern: '%' }]
  ] as const)('answers BAD_USER_INPUT for %s, rolls back, and never writes the new password', async (_label, engine, input) => {
    const app = await start({ engine })
    const response = await update(app, { password: FAKE, ...input })

    expect(errorCodes(response)).toStrictEqual(['BAD_USER_INPUT'])
    expect(steps(app)).toStrictEqual(['select db_account'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    expectNoPlaintext(app, response, FAKE)
  })

  it('answers NOT_FOUND for an account that does not exist, and writes nothing', async () => {
    const app = await start({ account: false })
    const response = await update(app, { password: FAKE }, MISSING)

    expect(errorCodes(response)).toStrictEqual(['NOT_FOUND'])
    expect(steps(app)).toStrictEqual(['select db_account'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
  })

  it('answers NOT_FOUND for an id that is no UUID, without a statement', async () => {
    const app = await start()

    expect(errorCodes(await update(app, { notes: 'x' }, 'nope'))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it.each([
    ['an empty password', { password: '' }],
    ['a null username', { username: null }],
    ['null roles', { roles: null }],
    ['a bad host pattern', { hostPattern: 'a b' }]
  ])('answers BAD_USER_INPUT for %s, before a statement is sent', async (_label, input) => {
    const app = await start()

    expect(errorCodes(await update(app, input))).toStrictEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements).toStrictEqual([])
    expect(app.fakeDb.transactions).toStrictEqual([])
  })

  it('rolls the new ciphertext back when the account cannot be updated', async () => {
    const app = await start({ failsOn: UPDATE_ACCOUNT, failure: Object.assign(new Error('x'), { code: '23505' }) })
    const response = await update(app, { password: OTHER_FAKE, username: 'dup' })

    expect(errorCodes(response)).toStrictEqual(['CONFLICT'])
    expect(steps(app)).toStrictEqual(['select db_account', 'update secret', 'update db_account'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    expectNoPlaintext(app, response, OTHER_FAKE)
  })

  it('keeps the secret when its deletion fails: the whole removal rolls back', async () => {
    const app = await start({ failsOn: DELETE_SECRET })
    const response = await update(app, { password: null })

    expect(errorCodes(response)).toStrictEqual(['INTERNAL_SERVER_ERROR'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
  })

  it('answers INTERNAL_SERVER_ERROR when the secret to re-encrypt is not there, and rolls back', async () => {
    running = await startTestApp({
      masterKeyRing: RING,
      db: {
        rows: (sql) => {
          if (CURRENT.test(sql)) return [{ id_secret: SECRET, engine: 'mongodb' }]

          return []
        }
      }
    })

    const response = await update(running, { password: OTHER_FAKE })

    expect(errorCodes(response)).toStrictEqual(['INTERNAL_SERVER_ERROR'])
    expect(running.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    expectNoPlaintext(running, response, OTHER_FAKE)
  })
})

describe('deleteDbAccount', () => {
  it('deletes the account by its id and answers true: the secret goes with it, by the database trigger', async () => {
    const app = await start()
    const response = await app.post({ query: DELETE, variables: { id: ACCOUNT } })

    expect(response.json()).toStrictEqual({ data: { deleteDbAccount: true } })
    expect(app.fakeDb.queries).toStrictEqual([
      { sql: 'delete from "qpanel"."db_account" where "id" = $1 returning "id"', parameters: [ACCOUNT] }
    ])
  })

  it('answers NOT_FOUND for an account that does not exist', async () => {
    const app = await start({ account: false })

    expect(errorCodes(await app.post({ query: DELETE, variables: { id: MISSING } }))).toStrictEqual(['NOT_FOUND'])
  })

  it('answers NOT_FOUND for an id that is no UUID, without a statement', async () => {
    const app = await start()

    expect(errorCodes(await app.post({ query: DELETE, variables: { id: 'nope' } }))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })
})

describe('DbInstance.accounts', () => {
  const INSTANCE_ROW = {
    id: INSTANCE,
    engine: 'mongodb',
    name: 'mongo-main',
    version: null,
    topology: 'standalone',
    replica_set_name: null,
    environments: ['production'],
    tls: false,
    srv_host: null,
    params: {},
    notes: null,
    created_at: CREATED,
    updated_at: UPDATED
  }
  const QUERY = `query ($id: ID!) { dbInstance(id: $id) { id accounts { ${FIELDS} } } }`

  async function startWithInstance(accounts: Record<string, unknown>[]): Promise<TestApp> {
    running = await startTestApp({
      db: {
        rows: (sql) => {
          if (/^select \* from "qpanel"."db_instance" where "id" = \$1$/u.test(sql)) return [INSTANCE_ROW]
          if (/^select \* from "qpanel"."db_account" /u.test(sql)) return accounts

          return []
        }
      }
    })

    return running
  }

  it('lists the accounts of the instance by username ignoring case, then by id, with the roles checked for the instance engine', async () => {
    const app = await startWithInstance([
      accountRow(),
      accountRow({ id: MISSING, username: 'b', id_secret: null, roles: ['read'] })
    ])
    const response = await app.post({ query: QUERY, variables: { id: INSTANCE } })

    expect(response.json()).toStrictEqual({
      data: {
        dbInstance: {
          id: INSTANCE,
          accounts: [
            ANSWER,
            {
              ...ANSWER,
              id: MISSING,
              username: 'b',
              hasPassword: false,
              secretId: null,
              roles: ['read'],
              knownRoles: ['read'],
              unknownRoles: []
            }
          ]
        }
      }
    })
    expect(app.fakeDb.queries.find((query) => /db_account/u.test(query.sql))).toStrictEqual({
      sql: 'select * from "qpanel"."db_account" where "id_db_instance" = $1 order by lower("username"), "id"',
      parameters: [INSTANCE]
    })
  })

  it('answers an empty list for an instance with no account', async () => {
    const app = await startWithInstance([])

    expect(((await app.post({ query: QUERY, variables: { id: INSTANCE } })).json() as { data: unknown }).data).toStrictEqual({
      dbInstance: { id: INSTANCE, accounts: [] }
    })
  })

  it('reads no account unless the query asks for them', async () => {
    const app = await startWithInstance([accountRow()])

    await app.post({ query: 'query ($id: ID!) { dbInstance(id: $id) { id } }', variables: { id: INSTANCE } })

    expect(app.fakeDb.statements.some((sql) => sql.includes('"db_account"'))).toBe(false)
  })
})

describe('dbAccount, DbAccount.instance', () => {
  const GET = `query ($id: ID!) { dbAccount(id: $id) { ${FIELDS} } }`
  const WITH_INSTANCE = `query ($id: ID!) { dbAccount(id: $id) { id instance { id engine name topology tls srvHost params nodes { host port position } } } }`
  const JOINED = /^select "qpanel"."db_account".\*, "qpanel"."db_instance"."engine" from /u
  const INSTANCE_ROW = {
    id: INSTANCE,
    engine: 'mongodb',
    name: 'mongo-main',
    version: null,
    topology: 'replica_set',
    replica_set_name: 'rs0',
    environments: ['production'],
    tls: true,
    srv_host: 'cluster0.example.test',
    params: { authSource: 'admin' },
    notes: null,
    created_at: CREATED,
    updated_at: UPDATED
  }
  const node = (host: string, position: number) => ({
    id: `0190aaaa-bbbb-7ccc-8ddd-eeeeffff01${position}0`,
    id_db_instance: INSTANCE,
    id_datacenter: INSTANCE,
    datacenter_name: 'Hetzner',
    id_server: null,
    host,
    port: 27_017,
    node_role: null,
    position,
    created_at: CREATED,
    updated_at: UPDATED
  })

  /** The addresses of these node rows, as the statement of the addresses answers them. */
  const addressesOf = (...nodes: ReturnType<typeof node>[]) =>
    nodes.map(({ id, host, port }) => ({ id_db_instance_node: id, host, port }))

  async function startWithAccount(
    account: Record<string, unknown>[] = [{ ...accountRow(), engine: 'mongodb' }]
  ): Promise<TestApp> {
    running = await startTestApp({
      db: {
        rows: (sql) => {
          if (JOINED.test(sql)) return account
          if (/^select \* from "qpanel"."db_instance" where "id" = \$1$/u.test(sql)) return [INSTANCE_ROW]
          if (/^select "qpanel"."db_instance_node_address".\*/u.test(sql))
            return addressesOf(node('b.example.test', 1), node('a.example.test', 0))
          if (/^select "qpanel"."db_instance_node".\*, /u.test(sql))
            return [node('b.example.test', 1), node('a.example.test', 0)]

          return []
        }
      }
    })

    return running
  }

  it('answers one account as the instance list answers it, with the roles checked for its instance engine, in one statement', async () => {
    const app = await startWithAccount()
    const response = await app.post({ query: GET, variables: { id: ACCOUNT } })

    expect(response.json()).toStrictEqual({ data: { dbAccount: ANSWER } })
    expect(app.fakeDb.queries).toStrictEqual([
      {
        sql: 'select "qpanel"."db_account".*, "qpanel"."db_instance"."engine" from "qpanel"."db_account" inner join "qpanel"."db_instance" on "qpanel"."db_instance"."id" = "qpanel"."db_account"."id_db_instance" where "qpanel"."db_account"."id" = $1',
        parameters: [ACCOUNT]
      }
    ])
  })

  it('checks the roles against the engine the join answered', async () => {
    const app = await startWithAccount([{ ...accountRow(), engine: 'postgres' }])
    const response = await app.post({ query: GET, variables: { id: ACCOUNT } })

    expect(response.json()).toMatchObject({ data: { dbAccount: { knownRoles: [], unknownRoles: ['root', 'my-own-role'] } } })
  })

  it('answers NOT_FOUND for an account that does not exist, and for an id that is no UUID without a statement', async () => {
    const app = await startWithAccount([])

    expect(errorCodes(await app.post({ query: GET, variables: { id: MISSING } }))).toStrictEqual(['NOT_FOUND'])
    app.fakeDb.statements.length = 0
    expect(errorCodes(await app.post({ query: GET, variables: { id: 'nope' } }))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it('answers the instance with its nodes in order, which is the input of a connection string, and reads it only when asked', async () => {
    const app = await startWithAccount()
    const response = await app.post({ query: WITH_INSTANCE, variables: { id: ACCOUNT } })

    expect(response.json()).toStrictEqual({
      data: {
        dbAccount: {
          id: ACCOUNT,
          instance: {
            id: INSTANCE,
            engine: 'MONGODB',
            name: 'mongo-main',
            topology: 'REPLICA_SET',
            tls: true,
            srvHost: 'cluster0.example.test',
            params: { authSource: 'admin' },
            nodes: [
              { host: 'b.example.test', port: 27_017, position: 1 },
              { host: 'a.example.test', port: 27_017, position: 0 }
            ]
          }
        }
      }
    })
    expect(app.fakeDb.queries.map((query) => query.parameters)).toStrictEqual([[ACCOUNT], [INSTANCE], [INSTANCE], [INSTANCE]])
  })

  it('does not read the instance when the query does not ask for it', async () => {
    const app = await startWithAccount()

    await app.post({ query: GET, variables: { id: ACCOUNT } })

    expect(app.fakeDb.statements).toHaveLength(1)
  })
})
