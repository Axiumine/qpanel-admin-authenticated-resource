import { setTimeout as sleep } from 'node:timers/promises'

import type { Database } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { auditEventsFor, uniqueUserAgent } from '../support/audit.mts'
import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The application database, its user, the subdomain links and the connection data against the real thing: PostgreSQL as
 * `qpanel_test_app` (the unique constraints, the restrict from an instance, the cascades, the trigger that deletes a secret with its
 * user, the `ON CONFLICT DO NOTHING` link, the joined reads) with the real master key ring file of a throwaway key, and the Redis
 * cluster as `qpanel_dev` (the session and the reveal limiter). Every instance, datacenter, domain, client and registrar carries this
 * file's run prefix. `audit_event` is append-only for the app role, so a test finds its own rows by a `User-Agent` of its own. Never the
 * `admin` row. Every password here is made up.
 */
const PREFIX = newRunPrefix()
const FAKE = 'an-obviously-made-up-password-1'
const OTHER_FAKE = 'another-obviously-made-up-password-2'
const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'

let service: LiveService
let db: Kysely<Database>
let authorization: string

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService()
  authorization = (await service.login()).authorization
  await clean()
})

afterAll(async () => {
  await clean()
  await service.stop()
  await db.destroy()
})

afterEach(clean)

/** Deletes what this file made, children before the parents that restrict them. */
async function clean() {
  const instances = await db.selectFrom('dbInstance').select('id').where('name', 'like', `${PREFIX}%`).execute()

  if (instances.length > 0) {
    await db
      .deleteFrom('appDatabase')
      .where(
        'idDbInstance',
        'in',
        instances.map((row) => row.id)
      )
      .execute()
  }

  await db.deleteFrom('dbInstance').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('server').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('datacenter').where('name', 'like', `${PREFIX}%`).execute()

  const clients = await db.selectFrom('client').select('id').where('legalName', 'like', `${PREFIX}%`).execute()

  if (clients.length > 0) {
    await db
      .deleteFrom('domain')
      .where(
        'idClient',
        'in',
        clients.map((row) => row.id)
      )
      .execute()
  }

  await db.deleteFrom('client').where('legalName', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('registrar').where('name', 'like', `${PREFIX}%`).execute()
}

const DATABASE_FIELDS = 'id idDbInstance name createdAt updatedAt'
const USER_FIELDS = `id idAppDatabase databaseName idDbInstance instanceName engine username authDatabase hostPattern roles hasPassword secretId
  knownRoles unknownRoles notes createdAt updatedAt`
const CREATE_DATABASE = `mutation ($input: AppDatabaseInput!) { createAppDatabase(input: $input) { ${DATABASE_FIELDS} } }`
const UPDATE_DATABASE = `mutation ($id: ID!, $input: AppDatabaseUpdateInput!) { updateAppDatabase(id: $id, input: $input) { ${DATABASE_FIELDS} } }`
const DELETE_DATABASE = 'mutation ($id: ID!) { deleteAppDatabase(id: $id) }'
const CREATE_USER = `mutation ($input: AppDatabaseUserInput!) { createAppDatabaseUser(input: $input) { ${USER_FIELDS} } }`
const UPDATE_USER = `mutation ($id: ID!, $input: AppDatabaseUserUpdateInput!) { updateAppDatabaseUser(id: $id, input: $input) { ${USER_FIELDS} } }`
const DELETE_USER = 'mutation ($id: ID!) { deleteAppDatabaseUser(id: $id) }'
const GET_USER = `query ($id: ID!) { appDatabaseUser(id: $id) { ${USER_FIELDS} } }`
const LINK = 'mutation ($s: ID!, $u: ID!) { linkSubdomainDatabaseUser(idSubdomain: $s, idAppDatabaseUser: $u) }'
const UNLINK = 'mutation ($s: ID!, $u: ID!) { unlinkSubdomainDatabaseUser(idSubdomain: $s, idAppDatabaseUser: $u) }'
const REVEAL = 'mutation ($id: ID!) { revealSecret(id: $id) }'

type Engine = 'mongodb' | 'redis' | 'postgres' | 'mysql' | 'neo4j' | 'qdrant'

async function instance(name: string, engine: Engine = 'postgres', topology: 'standalone' | 'cluster' = 'standalone') {
  const row = await db
    .insertInto('dbInstance')
    .values({ engine, topology, environments: ['testing'], name: `${PREFIX}${name}` })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

interface AppDatabase {
  id: string
  idDbInstance: string
  name: string
}

interface AppUser {
  id: string
  idAppDatabase: string
  databaseName: string
  idDbInstance: string
  instanceName: string
  engine: string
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

async function createDatabase(idDbInstance: string, name: string): Promise<AppDatabase> {
  const answer = await gql(service, authorization, CREATE_DATABASE, { input: { idDbInstance, name } })

  expect(answer.errors).toBeUndefined()

  return answer.data?.['createAppDatabase'] as AppDatabase
}

async function createUser(idAppDatabase: string, input: Record<string, unknown> = {}): Promise<AppUser> {
  const answer = await gql(service, authorization, CREATE_USER, { input: { idAppDatabase, username: 'app', ...input } })

  expect(answer.errors).toBeUndefined()

  return answer.data?.['createAppDatabaseUser'] as AppUser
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

let counter = 0

/** A subdomain straight into the tables, with its domain, client and registrar. */
async function subdomain(label: string): Promise<{ id: string; fqdn: string }> {
  counter += 1

  const registrar = await db
    .insertInto('registrar')
    .values({ name: `${PREFIX}registrar-${counter}` })
    .returning('id')
    .executeTakeFirstOrThrow()
  const client = await db
    .insertInto('client')
    .values({ legalName: `${PREFIX}client-${counter}` })
    .returning('id')
    .executeTakeFirstOrThrow()
  const domain = await db
    .insertInto('domain')
    .values({
      name: `${PREFIX}site-${String(counter).padStart(3, '0')}.example`,
      idRegistrar: registrar.id,
      idClient: client.id,
      expiresOn: '2031-06-30',
      priceCents: 1500
    })
    .returning(['id', 'name'])
    .executeTakeFirstOrThrow()
  const row = await db.insertInto('subdomain').values({ idDomain: domain.id, label }).returning('id').executeTakeFirstOrThrow()

  return { id: row.id, fqdn: `${label}.${domain.name}` }
}

describe('createAppDatabase', () => {
  it('stores the database on its instance and answers it', async () => {
    const instanceId = await instance('pg')
    const created = await createDatabase(instanceId, '  shop ')

    expect(created).toMatchObject({ idDbInstance: instanceId, name: 'shop' })
    expect(
      await db.selectFrom('appDatabase').select(['idDbInstance', 'name']).where('id', '=', created.id).executeTakeFirst()
    ).toStrictEqual({ idDbInstance: instanceId, name: 'shop' })
  })

  it('answers CONFLICT for a name taken on the same instance, and takes it on another', async () => {
    const first = await instance('one')
    const second = await instance('two')

    await createDatabase(first, 'shop')

    expect(
      codesOf(await gql(service, authorization, CREATE_DATABASE, { input: { idDbInstance: first, name: 'shop' } }))
    ).toStrictEqual(['CONFLICT'])
    expect((await createDatabase(second, 'shop')).name).toBe('shop')
  })

  it('checks the name against the engine of the real instance', async () => {
    const mongo = await instance('mongo', 'mongodb')
    const redis = await instance('redis', 'redis')
    const mysql = await instance('mysql', 'mysql')
    const postgres = await instance('postgres', 'postgres')
    const neo4j = await instance('neo4j', 'neo4j')
    const qdrant = await instance('qdrant', 'qdrant')

    expect((await createDatabase(neo4j, 'My.App-1')).name).toBe('my.app-1')
    expect((await createDatabase(qdrant, 'a'.repeat(255))).name).toHaveLength(255)
    expect((await createDatabase(mongo, 'my-app_1')).name).toBe('my-app_1')
    expect((await createDatabase(redis, '15')).name).toBe('15')
    expect((await createDatabase(mysql, 'a'.repeat(64))).name).toHaveLength(64)
    expect((await createDatabase(postgres, 'a'.repeat(63))).name).toHaveLength(63)

    const refused: [string, string][] = [
      [mongo, 'my.app'],
      [mongo, 'a'.repeat(64)],
      [redis, '16'],
      [redis, 'cache'],
      [mysql, 'a'.repeat(65)],
      [postgres, 'a'.repeat(64)],
      [postgres, '   '],
      [neo4j, 'my_app'],
      [neo4j, 'system'],
      [qdrant, 'a/b'],
      [qdrant, 'a'.repeat(256)]
    ]

    for (const [idDbInstance, name] of refused) {
      expect(codesOf(await gql(service, authorization, CREATE_DATABASE, { input: { idDbInstance, name } }))).toStrictEqual([
        'BAD_USER_INPUT'
      ])
    }
  })

  it('answers NOT_FOUND for an instance that does not exist, and for an id that is no UUID', async () => {
    for (const idDbInstance of [MISSING, 'nope']) {
      expect(codesOf(await gql(service, authorization, CREATE_DATABASE, { input: { idDbInstance, name: 'x' } }))).toStrictEqual([
        'NOT_FOUND'
      ])
    }
  })
})

describe('updateAppDatabase', () => {
  it('renames the database against the engine of its instance, and moves the update time', async () => {
    const created = await createDatabase(await instance('rename', 'redis'), '3')
    const answer = await gql(service, authorization, UPDATE_DATABASE, { id: created.id, input: { name: ' 4 ' } })

    expect(answer.data?.['updateAppDatabase']).toMatchObject({ id: created.id, name: '4' })
    expect(codesOf(await gql(service, authorization, UPDATE_DATABASE, { id: created.id, input: { name: '99' } }))).toStrictEqual(
      ['BAD_USER_INPUT']
    )
    expect((await db.selectFrom('appDatabase').select('name').where('id', '=', created.id).executeTakeFirstOrThrow()).name).toBe(
      '4'
    )
  })

  it('takes the database 0 alone on a Redis cluster, and leaves what an instance moved to a cluster already has', async () => {
    const cluster = await instance('cluster', 'redis', 'cluster')
    const refused = await gql(service, authorization, CREATE_DATABASE, { input: { idDbInstance: cluster, name: '1' } })

    expect(codesOf(refused)).toStrictEqual(['BAD_USER_INPUT'])
    expect((await createDatabase(cluster, '0')).name).toBe('0')

    const moved = await instance('moved', 'redis')
    const created = await createDatabase(moved, '3')

    await db.updateTable('dbInstance').set({ topology: 'cluster' }).where('id', '=', moved).execute()

    const rename = (name: string) => gql(service, authorization, UPDATE_DATABASE, { id: created.id, input: { name } })
    const untouched = await gql(service, authorization, UPDATE_DATABASE, { id: created.id, input: {} })

    expect(untouched.data?.['updateAppDatabase']).toMatchObject({ name: '3' })
    expect(codesOf(await rename('3'))).toStrictEqual(['BAD_USER_INPUT'])
    expect((await rename('0')).data?.['updateAppDatabase']).toMatchObject({ name: '0' })
  })

  it('answers the same database for an input that names nothing', async () => {
    const created = await createDatabase(await instance('same'), 'shop')
    const answer = await gql(service, authorization, UPDATE_DATABASE, { id: created.id, input: {} })

    expect(answer.data?.['updateAppDatabase']).toMatchObject({ id: created.id, name: 'shop' })
  })

  it('answers CONFLICT for a name taken on the instance, and leaves the database as it was', async () => {
    const instanceId = await instance('taken')
    const first = await createDatabase(instanceId, 'one')

    await createDatabase(instanceId, 'two')

    expect(codesOf(await gql(service, authorization, UPDATE_DATABASE, { id: first.id, input: { name: 'two' } }))).toStrictEqual([
      'CONFLICT'
    ])
    expect((await db.selectFrom('appDatabase').select('name').where('id', '=', first.id).executeTakeFirstOrThrow()).name).toBe(
      'one'
    )
  })

  it('answers NOT_FOUND for a database that does not exist, and for an id that is no UUID', async () => {
    for (const id of [MISSING, 'nope']) {
      expect(codesOf(await gql(service, authorization, UPDATE_DATABASE, { id, input: { name: 'x' } }))).toStrictEqual([
        'NOT_FOUND'
      ])
    }
  })
})

describe('deleteAppDatabase', () => {
  it('deletes the database, its users and their secrets and links, and leaves the instance', async () => {
    const instanceId = await instance('delete')
    const created = await createDatabase(instanceId, 'shop')
    const user = await createUser(created.id, { password: FAKE })
    const linked = await subdomain('api')

    await gql(service, authorization, LINK, { s: linked.id, u: user.id })

    expect((await gql(service, authorization, DELETE_DATABASE, { id: created.id })).data).toStrictEqual({
      deleteAppDatabase: true
    })
    expect(await db.selectFrom('appDatabase').select('id').where('id', '=', created.id).execute()).toStrictEqual([])
    expect(await db.selectFrom('appDatabaseUser').select('id').where('id', '=', user.id).execute()).toStrictEqual([])
    expect(await secretRow(user.secretId as string)).toBeUndefined()
    expect(
      await db.selectFrom('subdomainAppDatabase').select('idSubdomain').where('idAppDatabaseUser', '=', user.id).execute()
    ).toStrictEqual([])
    expect(await db.selectFrom('dbInstance').select('id').where('id', '=', instanceId).execute()).toHaveLength(1)
  })

  it('answers NOT_FOUND for a database that does not exist, and for an id that is no UUID', async () => {
    for (const id of [MISSING, 'nope']) {
      expect(codesOf(await gql(service, authorization, DELETE_DATABASE, { id }))).toStrictEqual(['NOT_FOUND'])
    }
  })
})

describe('createAppDatabaseUser', () => {
  it('stores the password encrypted for the purpose of an application user, answers the user without it, and reveals it back', async () => {
    const created = await createDatabase(await instance('mongo', 'mongodb'), 'shop')
    const user = await createUser(created.id, {
      authDatabase: ' admin ',
      roles: ['readWrite@shop', 'my-own-role'],
      password: FAKE,
      notes: ' the web app '
    })

    expect(user).toMatchObject({
      idAppDatabase: created.id,
      databaseName: 'shop',
      instanceName: `${PREFIX}mongo`,
      engine: 'MONGODB',
      username: 'app',
      authDatabase: 'admin',
      hostPattern: null,
      roles: ['readWrite@shop', 'my-own-role'],
      hasPassword: true,
      notes: 'the web app'
    })
    expect(user.knownRoles.concat(user.unknownRoles).sort()).toStrictEqual(['my-own-role', 'readWrite@shop'])
    expect(user.unknownRoles).toContain('my-own-role')
    expect(user.secretId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/u)

    const secret = await secretRow(user.secretId as string)

    expect(secret).toMatchObject({ id: user.secretId, purpose: 'app_database_user.password', keyVersion: 1, rotatedAt: null })
    expect(secret?.ciphertext).toHaveLength(Buffer.byteLength(FAKE))
    expect(secret?.iv).toHaveLength(12)
    expect(secret?.authTag).toHaveLength(16)
    expect(secret?.wrappedDek).toHaveLength(60)
    expect((await reveal(user.secretId as string, uniqueUserAgent('reveal-user'))).data).toStrictEqual({ revealSecret: FAKE })
  })

  it('keeps the plaintext out of every column of every row it wrote, and writes one audit row per reveal', async () => {
    const created = await createDatabase(await instance('columns'), 'shop')
    const user = await createUser(created.id, { password: FAKE })
    const row = await db.selectFrom('appDatabaseUser').selectAll().where('id', '=', user.id).executeTakeFirstOrThrow()
    const secret = await secretRow(user.secretId as string)
    const userAgent = uniqueUserAgent('audited-user')

    await reveal(user.secretId as string, userAgent)

    const events = await auditEventsFor(db, userAgent)

    expect(JSON.stringify({ row, secret }) + (secret?.ciphertext.toString('latin1') ?? '')).not.toContain(FAKE)
    expect(secret?.ciphertext.includes(Buffer.from(FAKE))).toBe(false)
    expect(row.idSecret).toBe(user.secretId)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      action: 'secret_revealed',
      entityType: 'secret',
      entityId: user.secretId,
      userAgent,
      detail: {}
    })
    expect(JSON.stringify(events)).not.toContain(FAKE)
  })

  it('stores no secret for a user with no password, or with a null one', async () => {
    const created = await createDatabase(await instance('nopass'), 'shop')
    const first = await createUser(created.id, { username: 'a' })
    const second = await createUser(created.id, { username: 'b', password: null })

    for (const user of [first, second]) {
      expect(user).toMatchObject({ hasPassword: false, secretId: null })
      expect(
        (await db.selectFrom('appDatabaseUser').select('idSecret').where('id', '=', user.id).executeTakeFirst())?.idSecret
      ).toBeNull()
    }
  })

  it('gives a MySQL user the % host and keeps the one it is given, and refuses a host for every other engine', async () => {
    const mysql = await createDatabase(await instance('my', 'mysql'), 'shop')

    expect(await createUser(mysql.id)).toMatchObject({ hostPattern: '%' })
    expect(await createUser(mysql.id, { username: 'other', hostPattern: ' 10.0.% ' })).toMatchObject({ hostPattern: '10.0.%' })

    for (const engine of ['mongodb', 'postgres', 'redis'] as const) {
      const created = await createDatabase(await instance(`host-${engine}`, engine), engine === 'redis' ? '1' : 'shop')

      expect(await createUser(created.id)).toMatchObject({ hostPattern: null })
      expect(
        codesOf(
          await gql(service, authorization, CREATE_USER, {
            input: { idAppDatabase: created.id, username: 'x', hostPattern: '%' }
          })
        )
      ).toStrictEqual(['BAD_USER_INPUT'])
    }
  })

  it('checks the roles against the catalogue of the engine of the instance, and allows free entries', async () => {
    const created = await createDatabase(await instance('roles'), 'shop')
    const user = await createUser(created.id, { roles: ['SUPERUSER', 'something-of-mine'] })

    expect(user).toMatchObject({ knownRoles: ['SUPERUSER'], unknownRoles: ['something-of-mine'] })
  })

  it('answers CONFLICT for a username taken on the same database, and stores no secret for the refused one', async () => {
    const instanceId = await instance('conflict')
    const first = await createDatabase(instanceId, 'one')
    const second = await createDatabase(instanceId, 'two')
    await createUser(first.id, { password: FAKE })

    // the database's own clock, which stamps the secret: a killed mutant of an earlier run may have left orphans, so only a new one counts
    const { rows } = await sql<{ started: Date }>`select clock_timestamp() as started`.execute(db)
    const started = rows[0]?.started as Date
    const answer = await gql(service, authorization, CREATE_USER, {
      input: { idAppDatabase: first.id, username: 'app', password: OTHER_FAKE }
    })
    const orphans = await db
      .selectFrom('secret')
      .select('id')
      .where('purpose', '=', 'app_database_user.password')
      .where('createdAt', '>=', started)
      .where((eb) =>
        eb.not(eb.exists(eb.selectFrom('appDatabaseUser').select('id').whereRef('appDatabaseUser.idSecret', '=', 'secret.id')))
      )
      .execute()

    expect(codesOf(answer)).toStrictEqual(['CONFLICT'])
    expect(JSON.stringify(answer)).not.toContain(OTHER_FAKE)
    expect(orphans).toStrictEqual([])
    expect((await createUser(second.id, { password: FAKE })).username).toBe('app')
  })

  it('refuses an empty password and one byte too many, and stores nothing', async () => {
    const created = await createDatabase(await instance('refused'), 'shop')

    for (const password of ['', 'p'.repeat(65_537)]) {
      expect(
        codesOf(
          await gql(service, authorization, CREATE_USER, { input: { idAppDatabase: created.id, username: 'x', password } })
        )
      ).toStrictEqual(['BAD_USER_INPUT'])
    }

    expect(await db.selectFrom('appDatabaseUser').select('id').where('idAppDatabase', '=', created.id).execute()).toStrictEqual(
      []
    )
  })

  it('answers NOT_FOUND for a database that does not exist, and for an id that is no UUID, and quotes no password', async () => {
    for (const idAppDatabase of [MISSING, 'nope']) {
      const answer = await gql(service, authorization, CREATE_USER, { input: { idAppDatabase, username: 'x', password: FAKE } })

      expect(codesOf(answer)).toStrictEqual(['NOT_FOUND'])
      expect(JSON.stringify(answer)).not.toContain(FAKE)
    }
  })
})

describe('updateAppDatabaseUser', () => {
  it('sets what is named and leaves the rest, and the password with it', async () => {
    const created = await createDatabase(await instance('patch'), 'shop')
    const user = await createUser(created.id, { roles: ['SUPERUSER'], password: FAKE, notes: 'n' })

    await age(user.secretId as string)

    const answer = await gql(service, authorization, UPDATE_USER, { id: user.id, input: { username: ' renamed ', notes: null } })

    expect((await secretRow(user.secretId as string))?.valueChangedAt).toStrictEqual(AGED)

    expect(answer.data?.['updateAppDatabaseUser']).toMatchObject({
      id: user.id,
      username: 'renamed',
      notes: null,
      roles: ['SUPERUSER'],
      hasPassword: true,
      secretId: user.secretId,
      databaseName: 'shop',
      instanceName: `${PREFIX}patch`,
      engine: 'POSTGRES'
    })
    expect((await reveal(user.secretId as string, uniqueUserAgent('patch'))).data).toStrictEqual({ revealSecret: FAKE })
  })

  it('re-encrypts the password in place: the same secret, a new ciphertext, the old password gone', async () => {
    const created = await createDatabase(await instance('rekey'), 'shop')
    const user = await createUser(created.id, { password: FAKE })

    expect((await secretRow(user.secretId as string))?.valueChangedAt).toStrictEqual(
      (await secretRow(user.secretId as string))?.createdAt
    )
    await age(user.secretId as string)

    const before = await secretRow(user.secretId as string)
    const answer = await gql(service, authorization, UPDATE_USER, { id: user.id, input: { password: OTHER_FAKE } })
    const after = await secretRow(user.secretId as string)

    expect(answer.data?.['updateAppDatabaseUser']).toMatchObject({ hasPassword: true, secretId: user.secretId })
    expect(after?.purpose).toBe('app_database_user.password')
    expect(after?.ciphertext.equals(before?.ciphertext as Buffer)).toBe(false)
    expect(after?.iv.equals(before?.iv as Buffer)).toBe(false)
    expect(after?.wrappedDek.equals(before?.wrappedDek as Buffer)).toBe(false)
    expect(after?.valueChangedAt).toStrictEqual(after?.updatedAt)
    expect(after?.valueChangedAt).not.toStrictEqual(AGED)
    expect((await reveal(user.secretId as string, uniqueUserAgent('rekey'))).data).toStrictEqual({ revealSecret: OTHER_FAKE })
  })

  it('stores the first password of a user that has none, as the purpose of an application user', async () => {
    const created = await createDatabase(await instance('first'), 'shop')
    const user = await createUser(created.id)
    const answer = await gql(service, authorization, UPDATE_USER, { id: user.id, input: { password: FAKE } })
    const updated = answer.data?.['updateAppDatabaseUser'] as AppUser

    expect(updated.hasPassword).toBe(true)
    expect((await secretRow(updated.secretId as string))?.purpose).toBe('app_database_user.password')
    expect((await reveal(updated.secretId as string, uniqueUserAgent('first'))).data).toStrictEqual({ revealSecret: FAKE })
  })

  it('removes the password with null: the secret row goes, the user stays, the old id reveals nothing', async () => {
    const created = await createDatabase(await instance('remove'), 'shop')
    const user = await createUser(created.id, { password: FAKE })
    const answer = await gql(service, authorization, UPDATE_USER, { id: user.id, input: { password: null } })
    const userAgent = uniqueUserAgent('removed-user')
    const revealed = await reveal(user.secretId as string, userAgent)

    expect(answer.data?.['updateAppDatabaseUser']).toMatchObject({ id: user.id, hasPassword: false, secretId: null })
    expect(await secretRow(user.secretId as string)).toBeUndefined()
    expect(revealed.errors?.map((error) => error.extensions.code)).toStrictEqual(['NOT_FOUND'])
    expect(await auditEventsFor(db, userAgent)).toStrictEqual([])
  })

  it('answers hasPassword false for null on a user that never had one', async () => {
    const created = await createDatabase(await instance('never'), 'shop')
    const user = await createUser(created.id)
    const answer = await gql(service, authorization, UPDATE_USER, { id: user.id, input: { password: null } })

    expect(answer.data?.['updateAppDatabaseUser']).toMatchObject({ hasPassword: false, secretId: null })
  })

  it('gives a MySQL user the % host when it is cleared, and refuses a host on the other engines', async () => {
    const mysql = await createUser((await createDatabase(await instance('my', 'mysql'), 'shop')).id, { hostPattern: '10.0.%' })
    const postgres = await createUser((await createDatabase(await instance('pg', 'postgres'), 'shop')).id)

    expect(
      (await gql(service, authorization, UPDATE_USER, { id: mysql.id, input: { hostPattern: null } })).data?.[
        'updateAppDatabaseUser'
      ]
    ).toMatchObject({ hostPattern: '%' })
    expect(
      codesOf(await gql(service, authorization, UPDATE_USER, { id: postgres.id, input: { hostPattern: '%' } }))
    ).toStrictEqual(['BAD_USER_INPUT'])
  })

  it('leaves the old password in place when the update is refused after it was read: nothing half-written', async () => {
    const created = await createDatabase(await instance('atomic'), 'shop')
    const user = await createUser(created.id, { password: FAKE })
    const other = await createUser(created.id, { username: 'other' })
    const answer = await gql(service, authorization, UPDATE_USER, {
      id: user.id,
      input: { username: other.username, password: OTHER_FAKE }
    })

    expect(codesOf(answer)).toStrictEqual(['CONFLICT'])
    expect(JSON.stringify(answer)).not.toContain(OTHER_FAKE)
    expect((await reveal(user.secretId as string, uniqueUserAgent('atomic'))).data).toStrictEqual({ revealSecret: FAKE })
  })

  it('answers NOT_FOUND for a user that does not exist and for an id that is no UUID, and refuses an empty password and a null username', async () => {
    for (const id of [MISSING, 'nope']) {
      expect(codesOf(await gql(service, authorization, UPDATE_USER, { id, input: { notes: 'x' } }))).toStrictEqual(['NOT_FOUND'])
    }

    const user = await createUser((await createDatabase(await instance('bad'), 'shop')).id)

    for (const input of [{ password: '' }, { username: null }, { roles: null }]) {
      expect(codesOf(await gql(service, authorization, UPDATE_USER, { id: user.id, input }))).toStrictEqual(['BAD_USER_INPUT'])
    }
  })
})

describe('two updates of one application user at once', () => {
  it('run one after the other: the second replaces the secret the first stored, and none is left with no user', async () => {
    const database = await createDatabase(await instance('twice'), 'twice')
    const user = await createUser(database.id)
    const requests: ReturnType<typeof gql>[] = []

    // This transaction holds the user's row, so both requests arrive before either can act on it.
    await db.transaction().execute(async (holder) => {
      await holder.selectFrom('appDatabaseUser').select('id').where('id', '=', user.id).forUpdate().execute()

      for (const password of [FAKE, OTHER_FAKE]) {
        requests.push(gql(service, authorization, UPDATE_USER, { id: user.id, input: { password } }))
      }
      await sleep(1000)
    })

    const answers = await Promise.all(requests)
    const secretIds = answers.map((answer) => (answer.data?.['updateAppDatabaseUser'] as AppUser).secretId)

    expect(secretIds[0]).toMatch(/^[0-9a-f-]{36}$/u)
    expect(secretIds[1]).toBe(secretIds[0])
  })
})

describe('deleteAppDatabaseUser', () => {
  it('deletes the user and, by the trigger, its secret, and takes its links with it', async () => {
    const created = await createDatabase(await instance('del'), 'shop')
    const user = await createUser(created.id, { password: FAKE })
    const linked = await subdomain('api')

    await gql(service, authorization, LINK, { s: linked.id, u: user.id })

    expect((await gql(service, authorization, DELETE_USER, { id: user.id })).data).toStrictEqual({ deleteAppDatabaseUser: true })
    expect(await secretRow(user.secretId as string)).toBeUndefined()
    expect(await db.selectFrom('subdomain').select('id').where('id', '=', linked.id).execute()).toHaveLength(1)
    expect(
      await db.selectFrom('subdomainAppDatabase').select('idSubdomain').where('idSubdomain', '=', linked.id).execute()
    ).toStrictEqual([])
  })

  it('answers NOT_FOUND for a user that does not exist, and for an id that is no UUID', async () => {
    for (const id of [MISSING, 'nope']) {
      expect(codesOf(await gql(service, authorization, DELETE_USER, { id }))).toStrictEqual(['NOT_FOUND'])
    }
  })
})

describe('the links', () => {
  it('links, answers true again for a link that exists without a second row, and unlinks', async () => {
    const created = await createDatabase(await instance('link'), 'shop')
    const user = await createUser(created.id)
    const linked = await subdomain('api')

    expect((await gql(service, authorization, LINK, { s: linked.id, u: user.id })).data).toStrictEqual({
      linkSubdomainDatabaseUser: true
    })
    expect((await gql(service, authorization, LINK, { s: linked.id, u: user.id })).data).toStrictEqual({
      linkSubdomainDatabaseUser: true
    })
    expect(
      await db.selectFrom('subdomainAppDatabase').select('idAppDatabaseUser').where('idSubdomain', '=', linked.id).execute()
    ).toStrictEqual([{ idAppDatabaseUser: user.id }])
    expect((await gql(service, authorization, UNLINK, { s: linked.id, u: user.id })).data).toStrictEqual({
      unlinkSubdomainDatabaseUser: true
    })
    expect((await gql(service, authorization, UNLINK, { s: linked.id, u: user.id })).data).toStrictEqual({
      unlinkSubdomainDatabaseUser: false
    })
    expect(
      await db.selectFrom('subdomainAppDatabase').select('idAppDatabaseUser').where('idSubdomain', '=', linked.id).execute()
    ).toStrictEqual([])
  })

  it('answers NOT_FOUND for linking a subdomain or a user that does not exist, or whose id is no UUID, and writes no link', async () => {
    const created = await createDatabase(await instance('missing'), 'shop')
    const user = await createUser(created.id)
    const linked = await subdomain('api')

    for (const ids of [
      { s: MISSING, u: user.id },
      { s: linked.id, u: MISSING },
      { s: 'nope', u: user.id },
      { s: linked.id, u: 'nope' }
    ]) {
      expect(codesOf(await gql(service, authorization, LINK, ids))).toStrictEqual(['NOT_FOUND'])
    }

    // unlinking a link that is not there is false, for ids that name nothing as for ids that name something; an id that is no UUID is
    // NOT_FOUND
    expect((await gql(service, authorization, UNLINK, { s: MISSING, u: user.id })).data).toStrictEqual({
      unlinkSubdomainDatabaseUser: false
    })
    expect((await gql(service, authorization, UNLINK, { s: linked.id, u: MISSING })).data).toStrictEqual({
      unlinkSubdomainDatabaseUser: false
    })

    for (const ids of [
      { s: 'nope', u: user.id },
      { s: linked.id, u: 'nope' }
    ]) {
      expect(codesOf(await gql(service, authorization, UNLINK, ids))).toStrictEqual(['NOT_FOUND'])
    }

    expect(
      await db.selectFrom('subdomainAppDatabase').select('idSubdomain').where('idSubdomain', '=', linked.id).execute()
    ).toStrictEqual([])
  })

  it('goes with the subdomain it names, and leaves the user', async () => {
    const created = await createDatabase(await instance('cascade'), 'shop')
    const user = await createUser(created.id)
    const linked = await subdomain('api')

    await gql(service, authorization, LINK, { s: linked.id, u: user.id })
    await db.deleteFrom('subdomain').where('id', '=', linked.id).execute()

    expect(
      await db.selectFrom('subdomainAppDatabase').select('idSubdomain').where('idAppDatabaseUser', '=', user.id).execute()
    ).toStrictEqual([])
    expect(await db.selectFrom('appDatabaseUser').select('id').where('id', '=', user.id).execute()).toHaveLength(1)
  })

  it('lists the users of a subdomain with their database and instance, ordered by instance, database and username, and the subdomains of a user with their fqdn', async () => {
    const instanceB = await instance('b-main')
    const instanceA = await instance('a-main', 'mysql')
    const dbB = await createDatabase(instanceB, 'zeta')
    const dbA = await createDatabase(instanceA, 'beta')
    const dbA2 = await createDatabase(instanceA, 'alpha')
    const second = await createUser(dbB.id, { username: 'bob' })
    const first = await createUser(dbA.id, { username: 'Zed' })
    const third = await createUser(dbA2.id, { username: 'carol' })
    const sub = await subdomain('api')
    const other = await subdomain('www')

    for (const user of [second, first, third]) {
      await gql(service, authorization, LINK, { s: sub.id, u: user.id })
    }

    await gql(service, authorization, LINK, { s: other.id, u: first.id })

    const answer = await gql(
      service,
      authorization,
      `query ($id: ID!) { domain(id: $id) { subdomains { id databaseUsers { id username databaseName instanceName engine hasPassword } } } }`,
      { id: (await db.selectFrom('subdomain').select('idDomain').where('id', '=', sub.id).executeTakeFirstOrThrow()).idDomain }
    )
    const users = (answer.data?.['domain'] as { subdomains: { databaseUsers: { id: string }[] }[] }).subdomains[0]?.databaseUsers

    expect(answer.errors).toBeUndefined()
    expect(users?.map((user) => user.id)).toStrictEqual([third.id, first.id, second.id])
    expect(users?.[0]).toMatchObject({
      username: 'carol',
      databaseName: 'alpha',
      instanceName: `${PREFIX}a-main`,
      engine: 'MYSQL',
      hasPassword: false
    })

    const subdomains = await gql(
      service,
      authorization,
      'query ($id: ID!) { appDatabaseUser(id: $id) { subdomains { id label fqdn } } }',
      {
        id: first.id
      }
    )

    expect(subdomains.data?.['appDatabaseUser']).toStrictEqual({
      subdomains: [
        { id: sub.id, label: 'api', fqdn: sub.fqdn },
        { id: other.id, label: 'www', fqdn: other.fqdn }
      ]
    })
  })

  it('lists the subdomains of a database, each once however many of its users it is linked to, by domain and label, with its instance and on its own', async () => {
    const instanceId = await instance('used')
    const shop = await createDatabase(instanceId, 'shop')
    const blog = await createDatabase(instanceId, 'blog')
    await createDatabase(instanceId, 'unused')
    const owner = await createUser(shop.id, { username: 'owner' })
    const reader = await createUser(shop.id, { username: 'reader' })
    const writer = await createUser(blog.id, { username: 'writer' })
    // The domains sort in the order they are made, so `www` of the first comes before `api` of the second.
    const first = await subdomain('www')
    const second = await subdomain('api')
    const { idDomain } = await db.selectFrom('subdomain').select('idDomain').where('id', '=', first.id).executeTakeFirstOrThrow()
    const sibling = await db
      .insertInto('subdomain')
      .values({ idDomain, label: 'admin' })
      .returning('id')
      .executeTakeFirstOrThrow()

    for (const [s, u] of [
      [second.id, owner.id],
      [first.id, owner.id],
      [first.id, reader.id],
      [sibling.id, reader.id],
      [second.id, writer.id]
    ]) {
      expect((await gql(service, authorization, LINK, { s, u })).errors).toBeUndefined()
    }

    const used = [
      { id: sibling.id, fqdn: first.fqdn.replace('www.', 'admin.') },
      { id: first.id, fqdn: first.fqdn },
      { id: second.id, fqdn: second.fqdn }
    ]
    const listed = await gql(
      service,
      authorization,
      'query ($id: ID!) { dbInstance(id: $id) { appDatabases { name subdomains { id fqdn } } } }',
      { id: instanceId }
    )

    expect(listed.data?.['dbInstance']).toStrictEqual({
      appDatabases: [
        { name: 'blog', subdomains: [{ id: second.id, fqdn: second.fqdn }] },
        { name: 'shop', subdomains: used },
        { name: 'unused', subdomains: [] }
      ]
    })

    // On its own, as a mutation answers it.
    const renamed = await gql(
      service,
      authorization,
      'mutation ($id: ID!) { updateAppDatabase(id: $id, input: { name: "store" }) { subdomains { id fqdn } } }',
      { id: shop.id }
    )

    expect(renamed.data?.['updateAppDatabase']).toStrictEqual({ subdomains: used })
  })
})

describe('appDatabaseUser, DbInstance.appDatabases and the connection data', () => {
  it('answers a user by id with no password, and NOT_FOUND for a user that does not exist or an id that is no UUID', async () => {
    const created = await createDatabase(await instance('get'), 'shop')
    const user = await createUser(created.id, { password: FAKE, roles: ['SUPERUSER'] })
    const answer = await gql(service, authorization, GET_USER, { id: user.id })

    expect(answer.data?.['appDatabaseUser']).toStrictEqual(user)
    expect(JSON.stringify(answer)).not.toContain(FAKE)

    for (const id of [MISSING, 'nope']) {
      expect(codesOf(await gql(service, authorization, GET_USER, { id }))).toStrictEqual(['NOT_FOUND'])
    }
  })

  it('answers every field a connection string needs from the user: its database, its instance and the ordered nodes', async () => {
    const datacenter = (
      await db
        .insertInto('datacenter')
        .values({ name: `${PREFIX}dc`, region: 'rack 1' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id
    const idServer = (
      await db
        .insertInto('server')
        .values({ idDatacenter: datacenter, name: `${PREFIX}db` })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id
    const created = await gql(
      service,
      authorization,
      `mutation ($input: DbInstanceInput!) { createDbInstance(input: $input) { id } }`,
      {
        input: {
          engine: 'MONGODB',
          name: `${PREFIX}conn`,
          topology: 'REPLICA_SET',
          replicaSetName: 'rs0',
          environments: ['TESTING'],
          tls: true,
          params: { authSource: 'admin' },
          nodes: [
            { idServer, addresses: [{ host: 'c.example.test', port: 27_019 }] },
            { idServer, addresses: [{ host: 'a.example.test', port: 27_017 }] },
            { idServer, addresses: [{ host: 'b.example.test', port: 27_018 }] }
          ]
        }
      }
    )

    expect(created.errors).toBeUndefined()

    const instanceId = (created.data?.['createDbInstance'] as { id: string }).id
    const database = await createDatabase(instanceId, 'shop')
    const user = await createUser(database.id, { roles: ['readWrite@shop'], password: FAKE })
    const answer = await gql(
      service,
      authorization,
      `query ($id: ID!) { appDatabaseUser(id: $id) { username hostPattern roles
        appDatabase { name instance { engine topology replicaSetName tls srvHost params nodes { host port position } } } } }`,
      { id: user.id }
    )

    expect(answer.errors).toBeUndefined()
    expect(answer.data?.['appDatabaseUser']).toStrictEqual({
      username: 'app',
      hostPattern: null,
      roles: ['readWrite@shop'],
      appDatabase: {
        name: 'shop',
        instance: {
          engine: 'MONGODB',
          topology: 'REPLICA_SET',
          replicaSetName: 'rs0',
          tls: true,
          srvHost: null,
          params: { authSource: 'admin' },
          nodes: [
            { host: 'c.example.test', port: 27_019, position: 0 },
            { host: 'a.example.test', port: 27_017, position: 1 },
            { host: 'b.example.test', port: 27_018, position: 2 }
          ]
        }
      }
    })
    expect(JSON.stringify(answer)).not.toContain(FAKE)
  })

  it('lists the databases of an instance by name with their users by username ignoring case, and an instance with none an empty list', async () => {
    const instanceId = await instance('detail')
    const empty = await instance('empty')
    const zeta = await createDatabase(instanceId, 'zeta')
    const alpha = await createDatabase(instanceId, 'alpha')

    await createUser(zeta.id, { username: 'bob' })
    await createUser(zeta.id, { username: 'Alice' })
    await createUser(alpha.id, { username: 'carol', password: FAKE })

    const answer = await gql(
      service,
      authorization,
      'query ($id: ID!) { dbInstance(id: $id) { appDatabases { name users { username databaseName hasPassword } } } }',
      { id: instanceId }
    )

    expect(answer.data?.['dbInstance']).toStrictEqual({
      appDatabases: [
        { name: 'alpha', users: [{ username: 'carol', databaseName: 'alpha', hasPassword: true }] },
        {
          name: 'zeta',
          users: [
            { username: 'Alice', databaseName: 'zeta', hasPassword: false },
            { username: 'bob', databaseName: 'zeta', hasPassword: false }
          ]
        }
      ]
    })
    expect(
      (await gql(service, authorization, 'query ($id: ID!) { dbInstance(id: $id) { appDatabases { id } } }', { id: empty }))
        .data?.['dbInstance']
    ).toStrictEqual({ appDatabases: [] })
  })

  it('answers a management account by id with its instance and nodes, and no password, and NOT_FOUND for a missing one', async () => {
    const instanceId = await instance('account', 'mongodb')
    const created = await gql(
      service,
      authorization,
      `mutation ($input: DbAccountInput!) { createDbAccount(input: $input) { id secretId } }`,
      { input: { idDbInstance: instanceId, username: 'root', authDatabase: 'admin', password: FAKE } }
    )
    const account = created.data?.['createDbAccount'] as { id: string; secretId: string }
    const answer = await gql(
      service,
      authorization,
      `query ($id: ID!) { dbAccount(id: $id) { username authDatabase hostPattern roles hasPassword secretId instance { engine name nodes { position } } } }`,
      { id: account.id }
    )

    expect(answer.data?.['dbAccount']).toStrictEqual({
      username: 'root',
      authDatabase: 'admin',
      hostPattern: null,
      roles: [],
      hasPassword: true,
      secretId: account.secretId,
      instance: { engine: 'MONGODB', name: `${PREFIX}account`, nodes: [] }
    })
    expect(JSON.stringify(answer)).not.toContain(FAKE)

    for (const id of [MISSING, 'nope']) {
      expect(codesOf(await gql(service, authorization, 'query ($id: ID!) { dbAccount(id: $id) { id } }', { id }))).toStrictEqual(
        ['NOT_FOUND']
      )
    }
  })
})
