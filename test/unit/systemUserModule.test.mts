import { randomBytes } from 'node:crypto'

import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'
import { errorCodes } from '../support/vault.mts'

/**
 * The system user operations over the real Koa and Apollo stack and a fake PostgreSQL: what a statement sequence shows and a real
 * database cannot (one transaction, the row lock, the order of the secret and its pointer). What the operations do is the
 * integration test's.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

const RING = { current: 1, keys: new Map([[1, randomBytes(32)]]) }

const ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const USER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const OTHER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
const WHEN = new Date('2026-12-27T10:00:00.000Z')

const SERVER = {
  id: ID,
  id_datacenter: OTHER_ID,
  name: 'web1',
  notes: null,
  created_at: WHEN,
  updated_at: WHEN,
  datacenter_name: 'home'
}

const user = (id: string, username: string, idPasswordSecret: string | null = null) => ({
  id,
  id_server: ID,
  username,
  shell: null,
  notes: null,
  id_password_secret: idPasswordSecret,
  created_at: WHEN,
  updated_at: WHEN
})

async function start(rows: (sql: string) => Record<string, unknown>[] = () => [], failsOn?: RegExp): Promise<TestApp> {
  running = await startTestApp({ db: { rows, ...(failsOn === undefined ? {} : { failsOn }) }, masterKeyRing: RING })

  return running
}

/** The verb and the table of every statement, and whether it holds the row. */
const steps = (app: TestApp) =>
  app.fakeDb.statements.map((sql) => {
    const verb = sql.split(' ')[0]
    const table = /(?:from|into|update) "qpanel"\."(\w+)"/u.exec(sql)?.[1]

    return `${verb} ${table}${sql.endsWith(' for update') ? ' for update' : ''}`
  })

const CREATE = `mutation { createSystemUser(input: { idServer: "${ID}", username: "a", password: "made-up" }) { id } }`
const update = (input: string) => `mutation { updateSystemUser(id: "${USER_ID}", input: ${input}) { id } }`
const DELETE = `mutation { deleteSystemUser(id: "${USER_ID}") }`

describe('every operation of the system user module', () => {
  it.each([
    ['createSystemUser', CREATE],
    ['updateSystemUser', update('{}')],
    ['deleteSystemUser', DELETE]
  ])('%s needs the session: without one nothing reaches PostgreSQL', async (_name, query) => {
    const app = await start()
    const response = await app.post({ query }, { authorization: `Bearer ${TOKEN.replace('access:', 'refresh:')}` })

    expect(response.status).toBe(498)
    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('createSystemUser', () => {
  it('rolls the password back when the user cannot be written', async () => {
    const app = await start((sql) => {
      if (sql.startsWith('select uuidv7()')) return [{ id: OTHER_ID }]

      return sql.startsWith('select "id"') ? [{ id: ID }] : []
    }, /^insert into "qpanel"."server_system_user"/u)
    const response = await app.post({ query: CREATE })

    expect(errorCodes(response)).toStrictEqual(['INTERNAL_SERVER_ERROR'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    expect(app.fakeDb.statements.some((sql) => sql.startsWith('insert into "qpanel"."secret"'))).toBe(true)
    expect(response.text).not.toContain('made-up')
  })

  it('writes nothing for a server that does not exist', async () => {
    const app = await start()
    const response = await app.post({ query: CREATE })

    expect(errorCodes(response)).toStrictEqual(['NOT_FOUND'])
    expect(steps(app)).toStrictEqual(['select server'])
  })
})

describe('updateSystemUser', () => {
  const answering =
    (idSecret: string | null = null) =>
    (sql: string) =>
      sql.startsWith('select uuidv7()') ? [{ id: OTHER_ID }] : [user(USER_ID, 'a', idSecret)]

  it('holds the user, then writes what the input names, in one transaction', async () => {
    const app = await start(answering())
    const response = await app.post({ query: update('{ shell: "/bin/sh" }') })

    expect(errorCodes(response)).toStrictEqual([])
    expect(steps(app)).toStrictEqual(['select server_system_user for update', 'update server_system_user'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'commit'])
  })

  it('stores a first password before the user that names it', async () => {
    const app = await start(answering())
    const response = await app.post({ query: update('{ password: "made-up" }') })

    expect(errorCodes(response)).toStrictEqual([])
    expect(steps(app).slice(-2)).toStrictEqual(['insert secret', 'update server_system_user'])
    expect(response.text).not.toContain('made-up')
  })

  it('removes the password after the user stops naming it', async () => {
    const app = await start(answering(OTHER_ID))
    const response = await app.post({ query: update('{ password: null }') })

    expect(errorCodes(response)).toStrictEqual([])
    expect(steps(app)).toStrictEqual(['select server_system_user for update', 'update server_system_user', 'delete secret'])
  })

  it('refuses a user that does not exist, and writes nothing', async () => {
    const app = await start()
    const response = await app.post({ query: update('{ shell: "/bin/sh" }') })

    expect(errorCodes(response)).toStrictEqual(['NOT_FOUND'])
    expect(steps(app)).toStrictEqual(['select server_system_user for update'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
  })
})

describe('deleteSystemUser', () => {
  it('answers NOT_FOUND when no row goes', async () => {
    const app = await start()

    expect(errorCodes(await app.post({ query: DELETE }))).toStrictEqual(['NOT_FOUND'])
  })
})

describe('Server.systemUsers', () => {
  it('reads the users of the server in one statement, by name ignoring case, then id', async () => {
    const app = await start((sql) =>
      sql.includes('"qpanel"."server_system_user"') ? [user(USER_ID, 'a', OTHER_ID), user(OTHER_ID, 'b')] : [SERVER]
    )
    const response = await app.post({ query: `{ server(id: "${ID}") { systemUsers { username hasPassword } } }` })

    expect(response.json()).toStrictEqual({
      data: {
        server: {
          systemUsers: [
            { username: 'a', hasPassword: true },
            { username: 'b', hasPassword: false }
          ]
        }
      }
    })
    expect(app.fakeDb.queries.slice(1)).toStrictEqual([
      {
        sql: 'select * from "qpanel"."server_system_user" where "id_server" = $1 order by lower("username"), "id"',
        parameters: [ID]
      }
    ])
  })
})
