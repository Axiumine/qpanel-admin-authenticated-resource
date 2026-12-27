import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { errorCodes, expectNoPlaintext, FAKE, OTHER_FAKE, RING, sent, shape } from '../support/vault.mts'

/**
 * The application database operations over the real Koa and Apollo stack, a fake PostgreSQL and a throwaway master key ring: the SQL each
 * one sends, the order of the statements and the transactions around them, the rules the engine puts on a name and on a host pattern, the
 * links, the lists (a constant number of statements however long they are), and that no plaintext reaches a response or an error.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

const INSTANCE = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const DATABASE = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
const USER = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003'
const SECRET = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0004'
const NEW_SECRET = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0005'
const SUBDOMAIN = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0006'
const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0009'
const CREATED = new Date('2026-11-28T10:00:00.123Z')
const UPDATED = new Date('2026-11-28T11:30:00.456Z')

type Engine = 'mongodb' | 'redis' | 'postgres' | 'mysql'

function databaseRow(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: DATABASE, id_db_instance: INSTANCE, name: 'app', created_at: CREATED, updated_at: UPDATED, ...extra }
}

/** A user as the joined select answers it: the table's columns and the names of its database and instance. */
function userRow(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: USER,
    id_app_database: DATABASE,
    username: 'app',
    auth_database: null,
    host_pattern: null,
    roles: ['readWrite@app', 'my-own-role'],
    id_secret: SECRET,
    notes: 'n',
    created_at: CREATED,
    updated_at: UPDATED,
    database_name: 'app',
    id_db_instance: INSTANCE,
    instance_name: 'mongo-main',
    engine: 'mongodb',
    ...extra
  }
}

const NEW_ID = /^select uuidv7\(\) as "id"$/u
const INSTANCE_ENGINE = /^select "engine", "topology" from "qpanel"."db_instance" where "id" = \$1$/u
const DATABASE_ENGINE =
  /^select "qpanel"."db_instance"."engine", "qpanel"."db_instance"."topology" from "qpanel"."app_database" /u
const CONTEXT = /^select "qpanel"."app_database"."name" as "database_name", /u
const USER_JOINED = /^select "qpanel"."app_database_user".\*, /u
const INSERT_DATABASE = /^insert into "qpanel"."app_database" /u
const UPDATE_DATABASE = /^update "qpanel"."app_database" /u
const DELETE_DATABASE = /^delete from "qpanel"."app_database" /u
const INSERT_USER = /^insert into "qpanel"."app_database_user" /u
const UPDATE_USER = /^update "qpanel"."app_database_user" /u
const DELETE_USER = /^delete from "qpanel"."app_database_user" /u
const INSERT_SECRET = /^insert into "qpanel"."secret" /u
const UPDATE_SECRET = /^update "qpanel"."secret" /u
const DELETE_SECRET = /^delete from "qpanel"."secret" /u

interface Scene {
  /** The engine of the instance everything is on. */
  readonly engine?: Engine
  /** Its topology: `standalone` unless a scene says otherwise. */
  readonly topology?: 'standalone' | 'cluster'
  /** What the user's row says about its secret (`null`: none). */
  readonly idSecret?: string | null
  /** The row the user's insert and update answer. */
  readonly row?: Record<string, unknown>
  /** `false`: the instance, the database or the user does not exist. */
  readonly found?: boolean
  readonly failsOn?: RegExp
  readonly failure?: unknown
}

/** The service over fakes, answering what each statement of a scene needs. */
async function start(scene: Scene = {}): Promise<TestApp> {
  const engine = scene.engine ?? 'mongodb'
  const idSecret = scene.idSecret === undefined ? SECRET : scene.idSecret
  const found = scene.found !== false

  running = await startTestApp({
    masterKeyRing: RING,
    db: {
      ...(scene.failsOn === undefined ? {} : { failsOn: scene.failsOn }),
      ...(scene.failure === undefined ? {} : { failure: scene.failure }),
      rows: (sql) => {
        if (NEW_ID.test(sql)) return [{ id: NEW_SECRET }]
        if (INSTANCE_ENGINE.test(sql) || DATABASE_ENGINE.test(sql))
          return found ? [{ engine, topology: scene.topology ?? 'standalone' }] : []
        if (CONTEXT.test(sql))
          return found ? [{ database_name: 'app', id_db_instance: INSTANCE, instance_name: 'mongo-main', engine }] : []
        if (USER_JOINED.test(sql)) return found ? [userRow({ id_secret: idSecret, engine })] : []
        if (INSERT_USER.test(sql) || UPDATE_USER.test(sql)) return [scene.row ?? userRow({ id_secret: idSecret })]
        if (INSERT_DATABASE.test(sql) || UPDATE_DATABASE.test(sql)) return [databaseRow()]
        if (UPDATE_SECRET.test(sql)) return [{ id: SECRET }]
        if (DELETE_DATABASE.test(sql) || DELETE_USER.test(sql)) return found ? [{ id: DATABASE }] : []

        return []
      }
    }
  })

  return running
}

/** `select db_instance`, `insert secret`: the verb and the table of every statement, to compare the order of what was sent. */
function steps(app: TestApp): string[] {
  return app.fakeDb.statements.map((sql) => {
    const table = /(?:from|into|update) "qpanel"\."(\w+)"/u.exec(sql)?.[1]

    return sql.startsWith('select uuidv7') ? 'select uuidv7' : `${sql.split(' ')[0]} ${table}`
  })
}

const DATABASE_FIELDS = 'id idDbInstance name createdAt updatedAt'
const USER_FIELDS = `id idAppDatabase databaseName idDbInstance instanceName engine username authDatabase hostPattern roles hasPassword secretId
  knownRoles unknownRoles notes createdAt updatedAt`
const CREATE_DATABASE = `mutation ($input: AppDatabaseInput!) { createAppDatabase(input: $input) { ${DATABASE_FIELDS} } }`
const UPDATE_DATABASE_MUTATION = `mutation ($id: ID!, $input: AppDatabaseUpdateInput!) { updateAppDatabase(id: $id, input: $input) { ${DATABASE_FIELDS} } }`
const DELETE_DATABASE_MUTATION = 'mutation ($id: ID!) { deleteAppDatabase(id: $id) }'
const CREATE_USER = `mutation ($input: AppDatabaseUserInput!) { createAppDatabaseUser(input: $input) { ${USER_FIELDS} } }`
const UPDATE_USER_MUTATION = `mutation ($id: ID!, $input: AppDatabaseUserUpdateInput!) { updateAppDatabaseUser(id: $id, input: $input) { ${USER_FIELDS} } }`
const DELETE_USER_MUTATION = 'mutation ($id: ID!) { deleteAppDatabaseUser(id: $id) }'
const GET_USER = `query ($id: ID!) { appDatabaseUser(id: $id) { ${USER_FIELDS} } }`
const LINK = 'mutation ($s: ID!, $u: ID!) { linkSubdomainDatabaseUser(idSubdomain: $s, idAppDatabaseUser: $u) }'
const UNLINK = 'mutation ($s: ID!, $u: ID!) { unlinkSubdomainDatabaseUser(idSubdomain: $s, idAppDatabaseUser: $u) }'

const createDatabase = (app: TestApp, input: Record<string, unknown>) =>
  app.post({ query: CREATE_DATABASE, variables: { input: { idDbInstance: INSTANCE, name: 'app', ...input } } })
const updateDatabase = (app: TestApp, input: Record<string, unknown>, id = DATABASE) =>
  app.post({ query: UPDATE_DATABASE_MUTATION, variables: { id, input } })
const createUser = (app: TestApp, input: Record<string, unknown>) =>
  app.post({ query: CREATE_USER, variables: { input: { idAppDatabase: DATABASE, username: 'app', ...input } } })
const updateUser = (app: TestApp, input: Record<string, unknown>, id = USER) =>
  app.post({ query: UPDATE_USER_MUTATION, variables: { id, input } })

const DATABASE_ANSWER = {
  id: DATABASE,
  idDbInstance: INSTANCE,
  name: 'app',
  createdAt: '2026-11-28T10:00:00.123Z',
  updatedAt: '2026-11-28T11:30:00.456Z'
}
const USER_ANSWER = {
  id: USER,
  idAppDatabase: DATABASE,
  databaseName: 'app',
  idDbInstance: INSTANCE,
  instanceName: 'mongo-main',
  engine: 'MONGODB',
  username: 'app',
  authDatabase: null,
  hostPattern: null,
  roles: ['readWrite@app', 'my-own-role'],
  hasPassword: true,
  secretId: SECRET,
  knownRoles: ['readWrite@app'],
  unknownRoles: ['my-own-role'],
  notes: 'n',
  createdAt: '2026-11-28T10:00:00.123Z',
  updatedAt: '2026-11-28T11:30:00.456Z'
}

describe('createAppDatabase', () => {
  it('reads the engine and the topology of the instance, then inserts the database with the name it accepts, and answers it', async () => {
    const app = await start()
    const response = await createDatabase(app, { name: '  app ' })

    expect(response.json()).toStrictEqual({ data: { createAppDatabase: DATABASE_ANSWER } })
    expect(app.fakeDb.queries).toStrictEqual([
      { sql: 'select "engine", "topology" from "qpanel"."db_instance" where "id" = $1', parameters: [INSTANCE] },
      {
        sql: 'insert into "qpanel"."app_database" ("id_db_instance", "name") values ($1, $2) returning *',
        parameters: [INSTANCE, 'app']
      }
    ])
    expect(app.fakeDb.transactions).toStrictEqual([])
  })

  it.each([
    ['a Redis name that is no database index', 'redis', '16'],
    ['a MongoDB name with a dot', 'mongodb', 'my.app'],
    ['a PostgreSQL name over 63 characters', 'postgres', 'a'.repeat(64)],
    ['a MySQL name over 64 characters', 'mysql', 'a'.repeat(65)],
    ['a blank name', 'postgres', '   ']
  ] as const)('answers BAD_USER_INPUT for %s, after reading the engine and before the insert', async (_label, engine, name) => {
    const app = await start({ engine })

    expect(errorCodes(await createDatabase(app, { name }))).toStrictEqual(['BAD_USER_INPUT'])
    expect(steps(app)).toStrictEqual(['select db_instance'])
  })

  it('takes a Redis database index', async () => {
    const app = await start({ engine: 'redis' })

    await createDatabase(app, { name: ' 7 ' })

    expect(sent(app, INSERT_DATABASE).parameters).toStrictEqual([INSTANCE, '7'])
  })

  it('takes the database 0 alone on a Redis cluster', async () => {
    const app = await start({ engine: 'redis', topology: 'cluster' })

    expect(errorCodes(await createDatabase(app, { name: '1' }))).toStrictEqual(['BAD_USER_INPUT'])
    expect(steps(app)).toStrictEqual(['select db_instance'])

    await createDatabase(app, { name: '0' })

    expect(sent(app, INSERT_DATABASE).parameters).toStrictEqual([INSTANCE, '0'])
  })

  it('answers NOT_FOUND for an instance that does not exist, and for an id that is no UUID without a statement', async () => {
    const app = await start({ found: false })

    expect(errorCodes(await createDatabase(app, {}))).toStrictEqual(['NOT_FOUND'])
    expect(steps(app)).toStrictEqual(['select db_instance'])
    app.fakeDb.statements.length = 0
    expect(errorCodes(await createDatabase(app, { idDbInstance: 'nope' }))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it('answers CONFLICT for a name taken on the instance', async () => {
    const app = await start({ failsOn: INSERT_DATABASE, failure: Object.assign(new Error('unique'), { code: '23505' }) })

    expect(errorCodes(await createDatabase(app, {}))).toStrictEqual(['CONFLICT'])
  })

  it('reads the users of the new database only when the query asks for them, in one statement', async () => {
    const app = await start()
    const response = await app.post({
      query: `mutation { createAppDatabase(input: { idDbInstance: "${INSTANCE}", name: "app" }) { id users { id } } }`
    })

    expect(response.json()).toStrictEqual({ data: { createAppDatabase: { id: DATABASE, users: [{ id: USER }] } } })
    expect(steps(app)).toStrictEqual(['select db_instance', 'insert app_database', 'select app_database_user'])

    expect(app.fakeDb.queries[2]?.parameters).toStrictEqual([DATABASE])
    expect(app.fakeDb.queries[2]?.sql).toMatch(
      / from "qpanel"."app_database_user" inner join "qpanel"."app_database" on "qpanel"."app_database"."id" = "qpanel"."app_database_user"."id_app_database" inner join "qpanel"."db_instance" on "qpanel"."db_instance"."id" = "qpanel"."app_database"."id_db_instance" where "qpanel"."app_database_user"."id_app_database" = \$1 order by lower\("qpanel"."app_database_user"."username"\), "qpanel"."app_database_user"."id"$/u
    )
  })
})

describe('updateAppDatabase', () => {
  it('reads the engine and the topology through the database, renames it, and sets the update time', async () => {
    const app = await start({ engine: 'postgres' })
    const response = await updateDatabase(app, { name: ' renamed ' })

    expect(response.json()).toStrictEqual({ data: { updateAppDatabase: DATABASE_ANSWER } })
    expect(app.fakeDb.queries).toStrictEqual([
      {
        sql: 'select "qpanel"."db_instance"."engine", "qpanel"."db_instance"."topology" from "qpanel"."app_database" inner join "qpanel"."db_instance" on "qpanel"."db_instance"."id" = "qpanel"."app_database"."id_db_instance" where "qpanel"."app_database"."id" = $1',
        parameters: [DATABASE]
      },
      {
        sql: 'update "qpanel"."app_database" set "name" = $1, "updated_at" = now() where "id" = $2 returning *',
        parameters: ['renamed', DATABASE]
      }
    ])
  })

  it('touches only the update time for an input that names nothing', async () => {
    const app = await start()

    await updateDatabase(app, {})

    expect(sent(app, UPDATE_DATABASE)).toStrictEqual({
      sql: 'update "qpanel"."app_database" set "updated_at" = now() where "id" = $1 returning *',
      parameters: [DATABASE]
    })
  })

  it('checks the name against the engine of the instance the database is on', async () => {
    const app = await start({ engine: 'redis' })

    expect(errorCodes(await updateDatabase(app, { name: 'cache' }))).toStrictEqual(['BAD_USER_INPUT'])
    expect(steps(app)).toStrictEqual(['select app_database'])
  })

  it('renames a database of a Redis cluster to 0 alone, and still touches one that is not renamed', async () => {
    const app = await start({ engine: 'redis', topology: 'cluster' })

    expect(errorCodes(await updateDatabase(app, { name: '3' }))).toStrictEqual(['BAD_USER_INPUT'])
    expect(steps(app)).toStrictEqual(['select app_database'])

    await updateDatabase(app, { name: '0' })

    expect(sent(app, UPDATE_DATABASE).parameters).toStrictEqual(['0', DATABASE])
    app.fakeDb.statements.length = 0
    expect((await updateDatabase(app, {})).json()).not.toHaveProperty('errors')
    expect(steps(app)).toStrictEqual(['select app_database', 'update app_database'])
  })

  it('refuses a null name as it refuses a blank one', async () => {
    // PostgreSQL takes almost any text, so only a blank name is refused here: nothing else a mutant could put in its place would be
    const app = await start({ engine: 'postgres' })

    expect(errorCodes(await updateDatabase(app, { name: null }))).toStrictEqual(['BAD_USER_INPUT'])
    expect(steps(app)).toStrictEqual(['select app_database'])
  })

  it('answers CONFLICT for a name taken on the instance', async () => {
    const app = await start({ failsOn: UPDATE_DATABASE, failure: Object.assign(new Error('unique'), { code: '23505' }) })

    expect(errorCodes(await updateDatabase(app, { name: 'taken' }))).toStrictEqual(['CONFLICT'])
  })

  it('answers NOT_FOUND for a database that does not exist, and for an id that is no UUID without a statement', async () => {
    const app = await start({ found: false })

    expect(errorCodes(await updateDatabase(app, { name: 'x' }, MISSING))).toStrictEqual(['NOT_FOUND'])
    expect(steps(app)).toStrictEqual(['select app_database'])
    app.fakeDb.statements.length = 0
    expect(errorCodes(await updateDatabase(app, { name: 'x' }, 'nope'))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })
})

describe('deleteAppDatabase', () => {
  it('deletes the database by its id and answers true', async () => {
    const app = await start()
    const response = await app.post({ query: DELETE_DATABASE_MUTATION, variables: { id: DATABASE } })

    expect(response.json()).toStrictEqual({ data: { deleteAppDatabase: true } })
    expect(app.fakeDb.queries).toStrictEqual([
      { sql: 'delete from "qpanel"."app_database" where "id" = $1 returning "id"', parameters: [DATABASE] }
    ])
  })

  it('answers NOT_FOUND for a database that does not exist, and for an id that is no UUID without a statement', async () => {
    const app = await start({ found: false })

    expect(errorCodes(await app.post({ query: DELETE_DATABASE_MUTATION, variables: { id: MISSING } }))).toStrictEqual([
      'NOT_FOUND'
    ])
    app.fakeDb.statements.length = 0
    expect(errorCodes(await app.post({ query: DELETE_DATABASE_MUTATION, variables: { id: 'nope' } }))).toStrictEqual([
      'NOT_FOUND'
    ])
    expect(app.fakeDb.statements).toStrictEqual([])
  })
})

describe('createAppDatabaseUser', () => {
  it('stores the user and its encrypted password in one transaction, and answers the user without the password', async () => {
    const app = await start({ row: userRow({ id_secret: NEW_SECRET }) })
    const response = await createUser(app, { roles: ['readWrite@app', 'my-own-role'], password: FAKE, notes: 'n' })

    expect(response.json()).toStrictEqual({ data: { createAppDatabaseUser: { ...USER_ANSWER, secretId: NEW_SECRET } } })
    expect(steps(app)).toStrictEqual(['select app_database', 'select uuidv7', 'insert secret', 'insert app_database_user'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'commit'])
    expectNoPlaintext(app, response, FAKE)
  })

  it('reads the database with the names and the engine of its instance in one statement, before the transaction', async () => {
    const app = await start({ row: userRow({ id_secret: NEW_SECRET }) })

    await createUser(app, { password: FAKE })

    expect(app.fakeDb.queries[0]).toStrictEqual({
      sql: 'select "qpanel"."app_database"."name" as "database_name", "qpanel"."app_database"."id_db_instance" as "id_db_instance", "qpanel"."db_instance"."name" as "instance_name", "qpanel"."db_instance"."engine" as "engine" from "qpanel"."app_database" inner join "qpanel"."db_instance" on "qpanel"."db_instance"."id" = "qpanel"."app_database"."id_db_instance" where "qpanel"."app_database"."id" = $1',
      parameters: [DATABASE]
    })
  })

  it('binds the ciphertext to the id the database chose and to the purpose of an application user, under the current key version', async () => {
    const app = await start({ row: userRow({ id_secret: NEW_SECRET }) })

    await createUser(app, { roles: ['readWrite@app'], password: FAKE })

    const secret = sent(app, INSERT_SECRET)

    expect(shape(secret.parameters)).toStrictEqual([
      NEW_SECRET,
      'app_database_user.password',
      `bytes:${Buffer.byteLength(FAKE)}`,
      'bytes:12',
      'bytes:16',
      'bytes:60',
      3
    ])
    expect(sent(app, INSERT_USER)).toStrictEqual({
      sql: 'insert into "qpanel"."app_database_user" ("roles", "username", "host_pattern", "id_app_database", "id_secret") values ($1, $2, $3, $4, $5) returning *',
      parameters: [['readWrite@app'], 'app', null, DATABASE, NEW_SECRET]
    })
  })

  it.each([
    ['none', {}],
    ['a null one', { password: null }]
  ])('stores no secret when the password is %s, and points nowhere', async (_label, input) => {
    const app = await start({ row: userRow({ id_secret: null }) })
    const response = await createUser(app, input)

    expect(response.json()).toMatchObject({ data: { createAppDatabaseUser: { hasPassword: false, secretId: null } } })
    expect(steps(app)).toStrictEqual(['select app_database', 'insert app_database_user'])
    expect(sent(app, INSERT_USER).parameters).toStrictEqual(['app', null, DATABASE, null])
  })

  it('stores the authentication database of a MongoDB user, trimmed, and answers it', async () => {
    const app = await start({ row: userRow({ id_secret: null, auth_database: 'admin' }) })
    const response = await createUser(app, { authDatabase: ' admin ' })

    expect(response.json()).toMatchObject({ data: { createAppDatabaseUser: { authDatabase: 'admin' } } })
    expect(sent(app, INSERT_USER).parameters).toStrictEqual(['admin', 'app', null, DATABASE, null])
  })

  it.each([
    ['a MySQL instance', 'mysql'],
    ['a PostgreSQL instance', 'postgres'],
    ['a Redis instance', 'redis']
  ] as const)('answers BAD_USER_INPUT for an authDatabase on %s, before a transaction is opened', async (_label, engine) => {
    const app = await start({ engine })

    expect(errorCodes(await createUser(app, { authDatabase: 'admin' }))).toStrictEqual(['BAD_USER_INPUT'])
    expect(steps(app)).toStrictEqual(['select app_database'])
    expect(app.fakeDb.transactions).toStrictEqual([])
  })

  it('gives a MySQL user the % host when none is named, and keeps the one that is', async () => {
    const app = await start({ engine: 'mysql', row: userRow({ id_secret: null, host_pattern: '%' }) })

    await createUser(app, {})
    await createUser(app, { hostPattern: ' 10.0.% ' })

    const [first, second] = app.fakeDb.queries.filter((query) => INSERT_USER.test(query.sql))

    expect(first?.parameters).toStrictEqual(['app', '%', DATABASE, null])
    expect(second?.parameters).toStrictEqual(['10.0.%', 'app', DATABASE, null])
  })

  it.each([
    ['a MongoDB instance', 'mongodb'],
    ['a PostgreSQL instance', 'postgres'],
    ['a Redis instance', 'redis']
  ] as const)('answers BAD_USER_INPUT for a hostPattern on %s, before a transaction is opened', async (_label, engine) => {
    const app = await start({ engine })
    const response = await createUser(app, { hostPattern: '%', password: FAKE })

    expect(errorCodes(response)).toStrictEqual(['BAD_USER_INPUT'])
    expect(steps(app)).toStrictEqual(['select app_database'])
    expect(app.fakeDb.transactions).toStrictEqual([])
    expectNoPlaintext(app, response, FAKE)
  })

  it('answers NOT_FOUND for a database that does not exist, and for an id that is no UUID without a statement', async () => {
    const app = await start({ found: false })

    expect(errorCodes(await createUser(app, { password: FAKE }))).toStrictEqual(['NOT_FOUND'])
    expect(steps(app)).toStrictEqual(['select app_database'])
    app.fakeDb.statements.length = 0
    expect(errorCodes(await createUser(app, { idAppDatabase: 'nope' }))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it.each([
    ['an empty password', { password: '' }],
    ['a password over the limit', { password: 'a'.repeat(65_537) }],
    ['a blank username', { username: '  ' }],
    ['null roles', { roles: null }],
    ['a host pattern with a quote', { hostPattern: "a'b" }]
  ])('answers BAD_USER_INPUT for %s, before a statement is sent', async (_label, input) => {
    const app = await start()

    expect(errorCodes(await createUser(app, input))).toStrictEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it('answers CONFLICT for a username taken on the database, and rolls the secret back with it', async () => {
    const app = await start({ failsOn: INSERT_USER, failure: Object.assign(new Error('unique'), { code: '23505' }) })
    const response = await createUser(app, { password: FAKE })

    expect(errorCodes(response)).toStrictEqual(['CONFLICT'])
    expect(steps(app)).toStrictEqual(['select app_database', 'select uuidv7', 'insert secret', 'insert app_database_user'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    expectNoPlaintext(app, response, FAKE)
  })

  it('answers a generic 500 when the secret cannot be written, and leaves the plaintext out of the response and the report', async () => {
    const app = await start({ failsOn: INSERT_SECRET })
    const response = await createUser(app, { password: FAKE })

    expect(errorCodes(response)).toStrictEqual(['INTERNAL_SERVER_ERROR'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    expect(app.reported).toHaveLength(1)
    expectNoPlaintext(app, response, FAKE)
  })
})

describe('updateAppDatabaseUser', () => {
  it('sets only what is named and the update time, leaves the password alone, and answers the user with its joined names', async () => {
    const app = await start()
    const response = await updateUser(app, { username: ' other ', notes: null })

    expect(response.json()).toStrictEqual({ data: { updateAppDatabaseUser: USER_ANSWER } })
    expect(steps(app)).toStrictEqual(['select app_database_user', 'update app_database_user'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'commit'])
    expect(sent(app, UPDATE_USER)).toStrictEqual({
      sql: 'update "qpanel"."app_database_user" set "notes" = $1, "username" = $2, "updated_at" = now() where "id" = $3 returning *',
      parameters: [null, 'other', USER]
    })
  })

  it('reads the user with its database and instance in one statement, inside the transaction, locking the user', async () => {
    const app = await start()

    await updateUser(app, {})

    expect(app.fakeDb.queries[0]).toStrictEqual({
      sql: 'select "qpanel"."app_database_user".*, "qpanel"."app_database"."name" as "database_name", "qpanel"."app_database"."id_db_instance" as "id_db_instance", "qpanel"."db_instance"."name" as "instance_name", "qpanel"."db_instance"."engine" as "engine" from "qpanel"."app_database_user" inner join "qpanel"."app_database" on "qpanel"."app_database"."id" = "qpanel"."app_database_user"."id_app_database" inner join "qpanel"."db_instance" on "qpanel"."db_instance"."id" = "qpanel"."app_database"."id_db_instance" where "qpanel"."app_database_user"."id" = $1 for update of "app_database_user"',
      parameters: [USER]
    })
  })

  it('answers the joined names of the user it read, not of the row it wrote', async () => {
    const app = await start({ row: userRow({ database_name: 'ignored', instance_name: 'ignored', engine: 'redis' }) })
    const response = await updateUser(app, { notes: 'x' })

    expect(response.json()).toMatchObject({
      data: { updateAppDatabaseUser: { databaseName: 'ignored', instanceName: 'ignored', engine: 'REDIS' } }
    })
  })

  it('re-encrypts the password IN PLACE when the user has one: the same secret, the purpose of an application user, the pointer untouched', async () => {
    const app = await start()
    const response = await updateUser(app, { password: OTHER_FAKE })

    expect(steps(app)).toStrictEqual(['select app_database_user', 'update secret', 'update app_database_user'])
    expect(shape(sent(app, UPDATE_SECRET).parameters)).toStrictEqual([
      `bytes:${Buffer.byteLength(OTHER_FAKE)}`,
      'bytes:12',
      'bytes:16',
      'bytes:60',
      3,
      SECRET
    ])
    expect(sent(app, UPDATE_USER).sql).toBe(
      'update "qpanel"."app_database_user" set "updated_at" = now() where "id" = $1 returning *'
    )
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'commit'])
    expectNoPlaintext(app, response, OTHER_FAKE)
  })

  it('stores the first password of a user that has none: a new secret, the pointer set to it', async () => {
    const app = await start({ idSecret: null, row: userRow({ id_secret: NEW_SECRET }) })
    const response = await updateUser(app, { password: FAKE })

    expect(response.json()).toMatchObject({ data: { updateAppDatabaseUser: { hasPassword: true, secretId: NEW_SECRET } } })
    expect(steps(app)).toStrictEqual(['select app_database_user', 'select uuidv7', 'insert secret', 'update app_database_user'])
    expect(shape(sent(app, INSERT_SECRET).parameters)[1]).toBe('app_database_user.password')
    expect(sent(app, UPDATE_USER)).toStrictEqual({
      sql: 'update "qpanel"."app_database_user" set "id_secret" = $1, "updated_at" = now() where "id" = $2 returning *',
      parameters: [NEW_SECRET, USER]
    })
    expectNoPlaintext(app, response, FAKE)
  })

  it('removes the password with null: the user stops pointing at the secret, and only then is the secret deleted', async () => {
    const app = await start({ row: userRow({ id_secret: null }) })
    const response = await updateUser(app, { password: null })

    expect(response.json()).toMatchObject({ data: { updateAppDatabaseUser: { hasPassword: false, secretId: null } } })
    expect(steps(app)).toStrictEqual(['select app_database_user', 'update app_database_user', 'delete secret'])
    expect(sent(app, UPDATE_USER)).toStrictEqual({
      sql: 'update "qpanel"."app_database_user" set "id_secret" = $1, "updated_at" = now() where "id" = $2 returning *',
      parameters: [null, USER]
    })
    expect(sent(app, DELETE_SECRET)).toStrictEqual({
      sql: 'delete from "qpanel"."secret" where "id" = $1',
      parameters: [SECRET]
    })
  })

  it('removes nothing when null is sent for a user that has no password', async () => {
    const app = await start({ idSecret: null, row: userRow({ id_secret: null }) })

    await updateUser(app, { password: null })

    expect(steps(app)).toStrictEqual(['select app_database_user', 'update app_database_user'])
  })

  it('replaces the authentication database of a MongoDB user', async () => {
    const app = await start()

    await updateUser(app, { authDatabase: ' admin ' })

    expect(app.fakeDb.queries.find((query) => UPDATE_USER.test(query.sql))?.parameters).toStrictEqual(['admin', USER])
  })

  it('gives a MySQL user the % host when it is cleared, and leaves the host alone when none is named', async () => {
    const app = await start({ engine: 'mysql', row: userRow({ host_pattern: '%' }) })

    await updateUser(app, { hostPattern: null })
    await updateUser(app, { notes: 'x' })

    const [cleared, other] = app.fakeDb.queries.filter((query) => UPDATE_USER.test(query.sql))

    expect(cleared?.parameters).toStrictEqual(['%', USER])
    expect(other?.sql).toBe(
      'update "qpanel"."app_database_user" set "notes" = $1, "updated_at" = now() where "id" = $2 returning *'
    )
  })

  it.each([
    ['a MongoDB user', 'mongodb'],
    ['a PostgreSQL user', 'postgres'],
    ['a Redis user', 'redis']
  ] as const)(
    'answers BAD_USER_INPUT for a hostPattern on %s, rolls back, and never writes the new password',
    async (_label, engine) => {
      const app = await start({ engine })
      const response = await updateUser(app, { hostPattern: '%', password: FAKE })

      expect(errorCodes(response)).toStrictEqual(['BAD_USER_INPUT'])
      expect(steps(app)).toStrictEqual(['select app_database_user'])
      expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
      expectNoPlaintext(app, response, FAKE)
    }
  )

  it('answers NOT_FOUND for a user that does not exist, and for an id that is no UUID without a statement', async () => {
    const app = await start({ found: false })

    expect(errorCodes(await updateUser(app, { password: FAKE }, MISSING))).toStrictEqual(['NOT_FOUND'])
    expect(steps(app)).toStrictEqual(['select app_database_user'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    app.fakeDb.statements.length = 0
    expect(errorCodes(await updateUser(app, { notes: 'x' }, 'nope'))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it.each([
    ['an empty password', { password: '' }],
    ['a null username', { username: null }],
    ['null roles', { roles: null }],
    ['a bad host pattern', { hostPattern: 'a b' }]
  ])('answers BAD_USER_INPUT for %s, before a statement is sent', async (_label, input) => {
    const app = await start()

    expect(errorCodes(await updateUser(app, input))).toStrictEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements).toStrictEqual([])
    expect(app.fakeDb.transactions).toStrictEqual([])
  })

  it('answers CONFLICT for a username taken on the database, and rolls the new ciphertext back with it', async () => {
    const app = await start({ failsOn: UPDATE_USER, failure: Object.assign(new Error('unique'), { code: '23505' }) })
    const response = await updateUser(app, { password: OTHER_FAKE, username: 'taken' })

    expect(errorCodes(response)).toStrictEqual(['CONFLICT'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    expectNoPlaintext(app, response, OTHER_FAKE)
  })
})

describe('deleteAppDatabaseUser', () => {
  it('deletes the user by its id and answers true: the secret and the links go with it, by the database', async () => {
    const app = await start()
    const response = await app.post({ query: DELETE_USER_MUTATION, variables: { id: USER } })

    expect(response.json()).toStrictEqual({ data: { deleteAppDatabaseUser: true } })
    expect(app.fakeDb.queries).toStrictEqual([
      { sql: 'delete from "qpanel"."app_database_user" where "id" = $1 returning "id"', parameters: [USER] }
    ])
  })

  it('answers NOT_FOUND for a user that does not exist, and for an id that is no UUID without a statement', async () => {
    const app = await start({ found: false })

    expect(errorCodes(await app.post({ query: DELETE_USER_MUTATION, variables: { id: MISSING } }))).toStrictEqual(['NOT_FOUND'])
    app.fakeDb.statements.length = 0
    expect(errorCodes(await app.post({ query: DELETE_USER_MUTATION, variables: { id: 'nope' } }))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })
})

describe('appDatabaseUser', () => {
  it('answers the user with its joined names in one statement, and no password', async () => {
    const app = await start()
    const response = await app.post({ query: GET_USER, variables: { id: USER } })

    expect(response.json()).toStrictEqual({ data: { appDatabaseUser: USER_ANSWER } })
    expect(app.fakeDb.queries).toHaveLength(1)
    expect(app.fakeDb.queries[0]?.parameters).toStrictEqual([USER])
    expect(app.fakeDb.queries[0]?.sql).toMatch(/where "qpanel"."app_database_user"."id" = \$1$/u)
    expect(response.text).not.toContain('ciphertext')
  })

  it('answers the database with its instance and the nodes in order, which is the whole input of a connection string', async () => {
    const instance = {
      id: INSTANCE,
      engine: 'mongodb',
      name: 'mongo-main',
      version: null,
      topology: 'replica_set',
      replica_set_name: 'rs0',
      environments: ['production'],
      tls: true,
      srv_host: null,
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

    running = await startTestApp({
      db: {
        rows: (sql) => {
          if (USER_JOINED.test(sql)) return [userRow()]
          if (/^select \* from "qpanel"."app_database" where "id" = \$1$/u.test(sql)) return [databaseRow()]
          if (/^select \* from "qpanel"."db_instance" where "id" = \$1$/u.test(sql)) return [instance]
          if (/^select "qpanel"."db_instance_node_address".\*/u.test(sql))
            return [node('a.example.test', 0), node('b.example.test', 1)].map(({ id, host, port }) => ({
              id_db_instance_node: id,
              host,
              port
            }))
          if (/^select "qpanel"."db_instance_node".\*, /u.test(sql))
            return [node('a.example.test', 0), node('b.example.test', 1)]

          return []
        }
      }
    })

    const response = await running.post({
      query: `query ($id: ID!) { appDatabaseUser(id: $id) { username hostPattern roles
        appDatabase { name instance { engine topology replicaSetName tls srvHost params nodes { host port position } } } } }`,
      variables: { id: USER }
    })

    expect(response.json()).toStrictEqual({
      data: {
        appDatabaseUser: {
          username: 'app',
          hostPattern: null,
          roles: ['readWrite@app', 'my-own-role'],
          appDatabase: {
            name: 'app',
            instance: {
              engine: 'MONGODB',
              topology: 'REPLICA_SET',
              replicaSetName: 'rs0',
              tls: true,
              srvHost: null,
              params: { authSource: 'admin' },
              nodes: [
                { host: 'a.example.test', port: 27_017, position: 0 },
                { host: 'b.example.test', port: 27_017, position: 1 }
              ]
            }
          }
        }
      }
    })
    expect(running.fakeDb.queries.map((query) => query.parameters)).toStrictEqual([
      [USER],
      [DATABASE],
      [INSTANCE],
      [INSTANCE],
      [INSTANCE]
    ])
  })

  it('answers NOT_FOUND for a user that does not exist, and for an id that is no UUID without a statement', async () => {
    const app = await start({ found: false })

    expect(errorCodes(await app.post({ query: GET_USER, variables: { id: MISSING } }))).toStrictEqual(['NOT_FOUND'])
    app.fakeDb.statements.length = 0
    expect(errorCodes(await app.post({ query: GET_USER, variables: { id: 'nope' } }))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })
})

describe('linkSubdomainDatabaseUser, unlinkSubdomainDatabaseUser', () => {
  const variables = { s: SUBDOMAIN, u: USER }

  /** The subdomain and the user exist, unless told otherwise. */
  async function startLinks(config: { subdomain?: boolean; user?: boolean; removed?: boolean } = {}): Promise<TestApp> {
    running = await startTestApp({
      db: {
        rows: (sql) => {
          if (/^select "id" from "qpanel"."subdomain" /u.test(sql)) return config.subdomain === false ? [] : [{ id: SUBDOMAIN }]
          if (/^select "id" from "qpanel"."app_database_user" /u.test(sql)) return config.user === false ? [] : [{ id: USER }]
          if (/^delete from "qpanel"."subdomain_app_database" /u.test(sql))
            return config.removed === false ? [] : [{ id_subdomain: SUBDOMAIN }]

          return []
        }
      }
    })

    return running
  }

  it('checks that both ends exist, then links them with an insert that does nothing on a conflict, and answers true', async () => {
    const app = await startLinks()
    const response = await app.post({ query: LINK, variables })

    expect(response.json()).toStrictEqual({ data: { linkSubdomainDatabaseUser: true } })
    expect(app.fakeDb.queries).toStrictEqual([
      { sql: 'select "id" from "qpanel"."subdomain" where "id" = $1', parameters: [SUBDOMAIN] },
      { sql: 'select "id" from "qpanel"."app_database_user" where "id" = $1', parameters: [USER] },
      {
        sql: 'insert into "qpanel"."subdomain_app_database" ("id_subdomain", "id_app_database_user") values ($1, $2) on conflict ("id_subdomain", "id_app_database_user") do nothing',
        parameters: [SUBDOMAIN, USER]
      }
    ])
    expect(app.fakeDb.transactions).toStrictEqual([])
  })

  it('answers true again for a link that exists: linking twice is the same statement and the same answer', async () => {
    const app = await startLinks()

    expect((await app.post({ query: LINK, variables })).json()).toStrictEqual({ data: { linkSubdomainDatabaseUser: true } })
    expect((await app.post({ query: LINK, variables })).json()).toStrictEqual({ data: { linkSubdomainDatabaseUser: true } })
  })

  it('answers NOT_FOUND for a subdomain that does not exist, before the user is read and before anything is written', async () => {
    const app = await startLinks({ subdomain: false })

    expect(errorCodes(await app.post({ query: LINK, variables }))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toHaveLength(1)
  })

  it('answers NOT_FOUND for a user that does not exist, before anything is written', async () => {
    const app = await startLinks({ user: false })

    expect(errorCodes(await app.post({ query: LINK, variables }))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toHaveLength(2)
  })

  it.each([
    ['the subdomain', { s: 'nope', u: USER }],
    ['the user', { s: SUBDOMAIN, u: 'nope' }]
  ])('answers NOT_FOUND for an id of %s that is no UUID, without a statement', async (_label, ids) => {
    const app = await startLinks()

    expect(errorCodes(await app.post({ query: LINK, variables: ids }))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })

  it('removes a link and answers true', async () => {
    const app = await startLinks()
    const response = await app.post({ query: UNLINK, variables })

    expect(response.json()).toStrictEqual({ data: { unlinkSubdomainDatabaseUser: true } })
    expect(app.fakeDb.queries).toStrictEqual([
      {
        sql: 'delete from "qpanel"."subdomain_app_database" where "id_subdomain" = $1 and "id_app_database_user" = $2 returning "id_subdomain"',
        parameters: [SUBDOMAIN, USER]
      }
    ])
  })

  it('answers false for a link that does not exist', async () => {
    const app = await startLinks({ removed: false })

    expect((await app.post({ query: UNLINK, variables })).json()).toStrictEqual({ data: { unlinkSubdomainDatabaseUser: false } })
  })

  it.each([
    ['the subdomain', { s: 'nope', u: USER }],
    ['the user', { s: SUBDOMAIN, u: 'nope' }]
  ])('answers NOT_FOUND for an id of %s that is no UUID, without a statement', async (_label, ids) => {
    const app = await startLinks()

    expect(errorCodes(await app.post({ query: UNLINK, variables: ids }))).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })
})

describe('the lists', () => {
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
  const SECOND_DATABASE = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0012'
  const DATABASE_SUBDOMAINS =
    'select distinct "qpanel"."subdomain".*, "qpanel"."domain"."name" as "domain_name", "qpanel"."app_database_user"."id_app_database" from "qpanel"."subdomain_app_database" inner join "qpanel"."app_database_user" on "qpanel"."app_database_user"."id" = "qpanel"."subdomain_app_database"."id_app_database_user" inner join "qpanel"."app_database" on "qpanel"."app_database"."id" = "qpanel"."app_database_user"."id_app_database" inner join "qpanel"."subdomain" on "qpanel"."subdomain"."id" = "qpanel"."subdomain_app_database"."id_subdomain" inner join "qpanel"."domain" on "qpanel"."domain"."id" = "qpanel"."subdomain"."id_domain"'
  const BY_NAME = 'order by "qpanel"."domain"."name", "qpanel"."subdomain"."label", "qpanel"."subdomain"."id"'

  /** A subdomain that uses a database, as the joined select answers it. */
  function linkRow(extra: Record<string, unknown>): Record<string, unknown> {
    return {
      id: SUBDOMAIN,
      id_domain: INSTANCE,
      label: 'api',
      environment: null,
      notes: null,
      created_at: CREATED,
      updated_at: UPDATED,
      domain_name: 'example.com',
      id_app_database: DATABASE,
      ...extra
    }
  }

  it('lists the databases of an instance with their users and subdomains in THREE statements (after the instance, its nodes and their addresses), and groups both by database', async () => {
    running = await startTestApp({
      db: {
        rows: (sql) => {
          if (/^select \* from "qpanel"."db_instance" where "id" = \$1$/u.test(sql)) return [INSTANCE_ROW]
          if (/^select \* from "qpanel"."app_database" /u.test(sql))
            return [databaseRow({ name: 'a' }), databaseRow({ id: SECOND_DATABASE, name: 'b' })]
          if (USER_JOINED.test(sql))
            return [
              userRow({ id: '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0021', username: 'one' }),
              userRow({ id: '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0022', id_app_database: SECOND_DATABASE, username: 'two' }),
              userRow({ id: '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0023', username: 'three' })
            ]
          if (/"subdomain_app_database"/u.test(sql))
            return [
              linkRow({ label: 'api' }),
              linkRow({ label: 'web', id_app_database: SECOND_DATABASE }),
              linkRow({ label: 'www' })
            ]

          return []
        }
      }
    })

    const response = await running.post({
      query: `{ dbInstance(id: "${INSTANCE}") { appDatabases { id name users { id username databaseName } subdomains { fqdn } } } }`
    })

    expect(response.json()).toStrictEqual({
      data: {
        dbInstance: {
          appDatabases: [
            {
              id: DATABASE,
              name: 'a',
              users: [
                { id: '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0021', username: 'one', databaseName: 'app' },
                { id: '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0023', username: 'three', databaseName: 'app' }
              ],
              subdomains: [{ fqdn: 'api.example.com' }, { fqdn: 'www.example.com' }]
            },
            {
              id: SECOND_DATABASE,
              name: 'b',
              users: [{ id: '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0022', username: 'two', databaseName: 'app' }],
              subdomains: [{ fqdn: 'web.example.com' }]
            }
          ]
        }
      }
    })
    expect(steps(running)).toStrictEqual([
      'select db_instance',
      'select db_instance_node',
      'select db_instance_node_address',
      'select app_database',
      'select app_database_user',
      'select subdomain_app_database'
    ])

    const [, , , databases, users, links] = running.fakeDb.queries

    expect(databases).toStrictEqual({
      sql: 'select * from "qpanel"."app_database" where "id_db_instance" = $1 order by "name", "id"',
      parameters: [INSTANCE]
    })
    expect(users?.sql).toMatch(
      / where "qpanel"."app_database"."id_db_instance" = \$1 order by lower\("qpanel"."app_database_user"."username"\), "qpanel"."app_database_user"."id"$/u
    )
    expect(users?.parameters).toStrictEqual([INSTANCE])
    expect(links).toStrictEqual({
      sql: `${DATABASE_SUBDOMAINS} where "qpanel"."app_database"."id_db_instance" = $1 ${BY_NAME}`,
      parameters: [INSTANCE]
    })
  })

  it('reads the subdomains of a database that did not come with its instance in one statement of its own', async () => {
    running = await startTestApp({
      db: {
        rows: (sql) => {
          if (UPDATE_DATABASE.test(sql)) return [databaseRow()]
          if (DATABASE_ENGINE.test(sql)) return [{ engine: 'mongodb', topology: 'standalone' }]
          if (/"subdomain_app_database"/u.test(sql)) return [linkRow({ label: 'api' })]

          return []
        }
      }
    })

    const response = await running.post({
      query: `mutation { updateAppDatabase(id: "${DATABASE}", input: { name: "app" }) { subdomains { fqdn } } }`
    })

    expect(response.json()).toStrictEqual({ data: { updateAppDatabase: { subdomains: [{ fqdn: 'api.example.com' }] } } })
    expect(running.fakeDb.queries.filter((query) => query.sql.includes('"subdomain_app_database"'))).toStrictEqual([
      {
        sql: `${DATABASE_SUBDOMAINS} where "qpanel"."app_database_user"."id_app_database" = $1 ${BY_NAME}`,
        parameters: [DATABASE]
      }
    ])
  })

  it('answers an empty list for an instance with no database', async () => {
    running = await startTestApp({
      db: { rows: (sql) => (/^select \* from "qpanel"."db_instance" where "id" = \$1$/u.test(sql) ? [INSTANCE_ROW] : []) }
    })

    const response = await running.post({ query: `{ dbInstance(id: "${INSTANCE}") { appDatabases { id } } }` })

    expect(response.json()).toStrictEqual({ data: { dbInstance: { appDatabases: [] } } })
  })

  it('reads no database unless the query asks for them', async () => {
    running = await startTestApp({
      db: { rows: (sql) => (/^select \* from "qpanel"."db_instance" where "id" = \$1$/u.test(sql) ? [INSTANCE_ROW] : []) }
    })

    await running.post({ query: `{ dbInstance(id: "${INSTANCE}") { id } }` })

    expect(running.fakeDb.statements.some((sql) => sql.includes('"app_database"'))).toBe(false)
  })

  it("does not read a database's users or subdomains again when the database came with them", async () => {
    running = await startTestApp({
      db: {
        rows: (sql) => {
          if (/^select \* from "qpanel"."db_instance" where "id" = \$1$/u.test(sql)) return [INSTANCE_ROW]
          if (/^select \* from "qpanel"."app_database" /u.test(sql)) return [databaseRow()]

          return []
        }
      }
    })

    await running.post({ query: `{ dbInstance(id: "${INSTANCE}") { appDatabases { users { id } subdomains { id } } } }` })

    expect(running.fakeDb.statements.filter((sql) => sql.startsWith('select "qpanel"."app_database_user".*'))).toHaveLength(1)
    expect(running.fakeDb.statements.filter((sql) => sql.includes('"subdomain_app_database"'))).toHaveLength(1)
  })

  describe('Subdomain.databaseUsers and AppDatabaseUser.subdomains', () => {
    const DOMAIN_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0030'
    const DOMAIN_ROW = {
      id: DOMAIN_ID,
      name: 'xn--mller-kva.de',
      id_registrar: INSTANCE,
      id_client: INSTANCE,
      expires_on: '2026-12-27',
      price_cents: 1500,
      invoice_frequency: 'annual',
      payment_terms_days: 30,
      auto_renew: false,
      notes: null,
      created_at: CREATED,
      updated_at: UPDATED,
      registrar_name: 'OVH',
      client_name: 'Acme'
    }
    const subdomainRow = {
      id: SUBDOMAIN,
      id_domain: DOMAIN_ID,
      label: 'api',
      environment: 'staging',
      notes: null,
      created_at: CREATED,
      updated_at: UPDATED
    }

    it('lists the users a subdomain uses with their joined names, in ONE statement, ordered by instance, database and username', async () => {
      running = await startTestApp({
        db: {
          rows: (sql) => {
            if (/inner join "qpanel"."registrar"/u.test(sql)) return [DOMAIN_ROW]
            if (/^select \* from "qpanel"."subdomain"/u.test(sql)) return [subdomainRow]
            if (/"subdomain_app_database"/u.test(sql))
              return [userRow({ username: 'one' }), userRow({ id: MISSING, username: 'two' })]

            return []
          }
        }
      })

      const response = await running.post({
        query: `{ domain(id: "${DOMAIN_ID}") { subdomains { id databaseUsers { id username databaseName instanceName engine hasPassword } } } }`
      })

      expect(response.json()).toStrictEqual({
        data: {
          domain: {
            subdomains: [
              {
                id: SUBDOMAIN,
                databaseUsers: [
                  {
                    id: USER,
                    username: 'one',
                    databaseName: 'app',
                    instanceName: 'mongo-main',
                    engine: 'MONGODB',
                    hasPassword: true
                  },
                  {
                    id: MISSING,
                    username: 'two',
                    databaseName: 'app',
                    instanceName: 'mongo-main',
                    engine: 'MONGODB',
                    hasPassword: true
                  }
                ]
              }
            ]
          }
        }
      })

      const query = running.fakeDb.queries.find((candidate) => /"subdomain_app_database"/u.test(candidate.sql))

      expect(query?.sql).toMatch(
        / inner join "qpanel"."subdomain_app_database" on "qpanel"."subdomain_app_database"."id_app_database_user" = "qpanel"."app_database_user"."id" where "qpanel"."subdomain_app_database"."id_subdomain" = \$1 order by lower\("qpanel"."db_instance"."name"\), "qpanel"."app_database"."name", lower\("qpanel"."app_database_user"."username"\), "qpanel"."app_database_user"."id"$/u
      )
      expect(query?.parameters).toStrictEqual([SUBDOMAIN])
    })

    it('lists the subdomains of a user with their fqdn in one statement, by domain and label', async () => {
      running = await startTestApp({
        db: {
          rows: (sql) => {
            if (USER_JOINED.test(sql)) return [userRow()]
            if (/"subdomain_app_database"/u.test(sql)) return [{ ...subdomainRow, domain_name: 'xn--mller-kva.de' }]

            return []
          }
        }
      })

      const response = await running.post({
        query: `{ appDatabaseUser(id: "${USER}") { subdomains { id idDomain label fqdn unicodeFqdn environment } } }`
      })

      expect(response.json()).toStrictEqual({
        data: {
          appDatabaseUser: {
            subdomains: [
              {
                id: SUBDOMAIN,
                idDomain: DOMAIN_ID,
                label: 'api',
                fqdn: 'api.xn--mller-kva.de',
                unicodeFqdn: 'api.müller.de',
                environment: 'STAGING'
              }
            ]
          }
        }
      })

      const query = running.fakeDb.queries.find((candidate) => /"subdomain_app_database"/u.test(candidate.sql))

      expect(query).toStrictEqual({
        sql: 'select "qpanel"."subdomain".*, "qpanel"."domain"."name" as "domain_name" from "qpanel"."subdomain_app_database" inner join "qpanel"."subdomain" on "qpanel"."subdomain"."id" = "qpanel"."subdomain_app_database"."id_subdomain" inner join "qpanel"."domain" on "qpanel"."domain"."id" = "qpanel"."subdomain"."id_domain" where "qpanel"."subdomain_app_database"."id_app_database_user" = $1 order by "qpanel"."domain"."name", "qpanel"."subdomain"."label", "qpanel"."subdomain"."id"',
        parameters: [USER]
      })
    })
  })
})
