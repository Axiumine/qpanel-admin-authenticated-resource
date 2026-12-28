import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { errorCodes, expectNoPlaintext, FAKE, OTHER_FAKE, RING } from '../support/vault.mts'

/**
 * `createSubdomain` given everything at once, over the real Koa and Apollo stack, a fake PostgreSQL and a throwaway master key ring:
 * the order of the statements, the one transaction around them, what is checked before anything is written, and that no password
 * reaches a response, an error or a statement in the clear.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

const DOMAIN = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const SUBDOMAIN = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
const SERVER = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003'
const USER = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0004'
const SECOND_USER = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0005'
const DATABASE = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0006'
const NEW_DATABASE = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0007'
const INSTANCE = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0008'
const MADE_USER = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0009'
const SECRET = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff000a'
const AT = new Date('2026-11-28T10:00:00.123Z')

const SUBDOMAIN_ROW = {
  id: SUBDOMAIN,
  id_domain: DOMAIN,
  label: '@',
  environment: null,
  notes: null,
  created_at: AT,
  updated_at: AT
}

interface Scene {
  readonly engine?: 'mongodb' | 'mysql' | 'postgres'
  /** The ids the lookups find; every one by default. */
  readonly servers?: readonly string[]
  readonly users?: readonly string[]
  readonly database?: boolean
  readonly instance?: boolean
  readonly failsOn?: RegExp
  readonly failure?: unknown
}

async function start(scene: Scene = {}): Promise<TestApp> {
  const engine = scene.engine ?? 'mongodb'
  const only = (found: boolean, row: Record<string, unknown>) => (found ? [row] : [])

  running = await startTestApp({
    masterKeyRing: RING,
    db: {
      ...(scene.failsOn === undefined ? {} : { failsOn: scene.failsOn }),
      ...(scene.failure === undefined ? {} : { failure: scene.failure }),
      rows: (sql) => {
        if (sql.startsWith('select "name", "kind" from "qpanel"."domain"')) return [{ name: 'example.com' }]
        if (sql.startsWith('insert into "qpanel"."subdomain" ')) return [SUBDOMAIN_ROW]
        if (sql.startsWith('select "id" from "qpanel"."server"')) return (scene.servers ?? [SERVER]).map((id) => ({ id }))
        if (sql.startsWith('select "id" from "qpanel"."app_database_user"'))
          return (scene.users ?? [USER, SECOND_USER]).map((id) => ({ id }))
        if (sql.startsWith('select "qpanel"."app_database"."name" as "database_name"'))
          return only(scene.database !== false, {
            database_name: 'shop',
            id_db_instance: INSTANCE,
            instance_name: 'main',
            engine
          })
        if (sql.startsWith('select "engine", "topology" from "qpanel"."db_instance"'))
          return only(scene.instance !== false, { engine, topology: 'standalone' })
        if (sql.startsWith('insert into "qpanel"."app_database" ')) return [{ id: NEW_DATABASE }]
        if (sql.startsWith('select uuidv7()')) return [{ id: SECRET }]
        if (sql.startsWith('insert into "qpanel"."app_database_user" ')) return [{ id: MADE_USER }]

        return []
      }
    }
  })

  return running
}

/** The verb and the table of every statement, in order. */
function steps(app: TestApp): string[] {
  return app.fakeDb.statements.map((sql) => {
    const table = /(?:from|into|update) "qpanel"\."(\w+)"/u.exec(sql)?.[1]

    return sql.startsWith('select uuidv7') ? 'select uuidv7' : `${sql.split(' ')[0]} ${table}`
  })
}

/** The statements that start so, with their parameters. */
const queries = (app: TestApp, opening: string) => app.fakeDb.queries.filter((query) => query.sql.startsWith(opening))

const CREATE = 'mutation ($input: SubdomainInput!) { createSubdomain(input: $input) { id label fqdn } }'
const create = (app: TestApp, extra: Record<string, unknown> = {}) =>
  app.post({ query: CREATE, variables: { input: { idDomain: DOMAIN, label: '@', ...extra } } })

describe('createSubdomain with its contents', () => {
  const everything = {
    services: [
      { name: 'web', port: 443, idServer: SERVER, host: 'localhost' },
      { name: 'ssh', port: 22, idServer: SERVER }
    ],
    idAppDatabaseUsers: [USER, SECOND_USER],
    newDatabaseUsers: [
      { idAppDatabase: DATABASE, username: 'reader' },
      { newDatabase: { idDbInstance: INSTANCE, name: 'orders' }, username: 'writer', password: FAKE }
    ]
  }

  it('writes the subdomain, its services, the links and the new users with their database and password in one transaction', async () => {
    const app = await start()
    const response = await create(app, everything)

    expect(response.json()).toEqual({ data: { createSubdomain: { id: SUBDOMAIN, label: '@', fqdn: 'example.com' } } })
    expect(steps(app)).toEqual([
      'select domain',
      'insert subdomain',
      'select server',
      'select app_database_user',
      'insert service',
      'insert service',
      'insert subdomain_app_database',
      'insert subdomain_app_database',
      'select app_database',
      'insert app_database_user',
      'insert subdomain_app_database',
      'select db_instance',
      'insert app_database',
      'select uuidv7',
      'insert secret',
      'insert app_database_user',
      'insert subdomain_app_database'
    ])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
    expectNoPlaintext(app, response, FAKE)
  })

  it('writes each statement with the ids it was given and the ones the transaction made', async () => {
    const app = await start()

    await create(app, everything)

    expect(queries(app, 'select "id" from "qpanel"."server"')[0]?.parameters).toEqual([SERVER])
    expect(queries(app, 'select "id" from "qpanel"."app_database_user"')[0]).toEqual({
      sql: 'select "id" from "qpanel"."app_database_user" where "id" in ($1, $2)',
      parameters: [USER, SECOND_USER]
    })
    expect(queries(app, 'insert into "qpanel"."service"').map((query) => query.parameters)).toEqual([
      [443, SERVER, 'localhost', 'web', SUBDOMAIN],
      [22, SERVER, 'ssh', SUBDOMAIN]
    ])
    expect(queries(app, 'insert into "qpanel"."subdomain_app_database"').map((query) => query.parameters)).toEqual([
      [SUBDOMAIN, USER],
      [SUBDOMAIN, SECOND_USER],
      [SUBDOMAIN, MADE_USER],
      [SUBDOMAIN, MADE_USER]
    ])
    expect(queries(app, 'insert into "qpanel"."app_database" ')[0]?.parameters).toEqual([INSTANCE, 'orders'])

    const [reader, writer] = queries(app, 'insert into "qpanel"."app_database_user"')

    expect(reader?.parameters).toEqual(['reader', null, DATABASE, null])
    expect(writer?.parameters).toEqual(['writer', null, NEW_DATABASE, SECRET])
    expect(queries(app, 'insert into "qpanel"."secret"')[0]?.parameters).toContain('app_database_user.password')
  })

  it('gives a new MySQL user any host when none is named', async () => {
    const app = await start({ engine: 'mysql' })

    await create(app, { newDatabaseUsers: [{ idAppDatabase: DATABASE, username: 'u' }] })

    expect(queries(app, 'insert into "qpanel"."app_database_user"')[0]?.parameters).toEqual(['u', '%', DATABASE, null])
  })

  it('asks for nothing it was not given: the domain and the subdomain alone, in a transaction', async () => {
    const app = await start()

    await create(app, { services: [], idAppDatabaseUsers: [], newDatabaseUsers: null })

    expect(steps(app)).toEqual(['select domain', 'insert subdomain'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('asks for no server when no service names one', async () => {
    const app = await start()

    await create(app, { services: [{ name: 'web' }] })

    expect(steps(app)).toEqual(['select domain', 'insert subdomain', 'insert service'])
  })

  it('asks for a server once, whatever the case each service writes its id in', async () => {
    const app = await start()
    const response = await create(app, {
      services: [
        { name: 'web', idServer: SERVER.toUpperCase() },
        { name: 'ssh', idServer: SERVER }
      ]
    })

    expect(response.json()).toMatchObject({ data: { createSubdomain: { id: SUBDOMAIN } } })
    expect(queries(app, 'select "id" from "qpanel"."server"')).toEqual([
      { sql: 'select "id" from "qpanel"."server" where "id" in ($1)', parameters: [SERVER] }
    ])
  })

  it('reads the engine and topology of the instance a new database goes on', async () => {
    const app = await start()

    await create(app, { newDatabaseUsers: [{ newDatabase: { idDbInstance: INSTANCE, name: 'orders' }, username: 'u' }] })

    expect(queries(app, 'select "engine"')).toEqual([
      { sql: 'select "engine", "topology" from "qpanel"."db_instance" where "id" = $1', parameters: [INSTANCE] }
    ])
  })

  it.each([
    ['a bad service', { services: [{ name: ' ' }] }],
    ['a host without a server', { services: [{ name: 'web', host: '10.0.0.1' }] }],
    ['a user id that is not a UUID', { idAppDatabaseUsers: ['nope'] }],
    ['a new user with no database', { newDatabaseUsers: [{ username: 'u' }] }],
    ['an empty password', { newDatabaseUsers: [{ idAppDatabase: DATABASE, username: 'u', password: '' }] }]
  ])('refuses %s before a transaction opens', async (_label, extra) => {
    const app = await start()

    expect(errorCodes(await create(app, extra))).toEqual(['BAD_USER_INPUT'])
    expect(steps(app)).toEqual(['select domain'])
    expect(app.fakeDb.transactions).toEqual([])
  })

  it.each([
    ['a server that is not there', { servers: [] }, { services: [{ name: 'web', idServer: SERVER }] }],
    ['a user that is not there', { users: [USER] }, { idAppDatabaseUsers: [USER, SECOND_USER] }],
    ['a database that is not there', { database: false }, { newDatabaseUsers: [{ idAppDatabase: DATABASE, username: 'u' }] }],
    [
      'an instance that is not there',
      { instance: false },
      { newDatabaseUsers: [{ newDatabase: { idDbInstance: INSTANCE, name: 'a' }, username: 'u' }] }
    ],
    [
      'a database name the engine refuses',
      {},
      { newDatabaseUsers: [{ newDatabase: { idDbInstance: INSTANCE, name: 'a b' }, username: 'u' }] }
    ],
    [
      'a host pattern the engine does not have',
      {},
      { newDatabaseUsers: [{ idAppDatabase: DATABASE, username: 'u', hostPattern: '%', password: OTHER_FAKE }] }
    ]
  ] as const)('refuses %s and rolls everything back', async (_label, scene, extra) => {
    const app = await start(scene)
    const response = await create(app, extra)

    expect(errorCodes(response)).toEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
    expect(queries(app, 'insert into "qpanel"."app_database_user"')).toEqual([])
    expect(queries(app, 'insert into "qpanel"."subdomain_app_database"')).toEqual([])
    expectNoPlaintext(app, response, OTHER_FAKE)
  })

  it.each([
    ['the label', /^insert into "qpanel"."subdomain" /u],
    ['a service', /^insert into "qpanel"."service"/u],
    ['a link', /^insert into "qpanel"."subdomain_app_database"/u],
    ['a database name', /^insert into "qpanel"."app_database" /u],
    ['a username', /^insert into "qpanel"."app_database_user"/u]
  ])('answers CONFLICT when %s is taken, rolls everything back and reports nothing', async (_label, failsOn) => {
    const app = await start({ failsOn, failure: Object.assign(new Error('duplicate key'), { code: '23505' }) })
    const response = await create(app, everything)

    expect(errorCodes(response)).toEqual(['CONFLICT'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
    expect(app.reported).toEqual([])
    expectNoPlaintext(app, response, FAKE)
  })
})
