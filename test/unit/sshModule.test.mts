import { randomBytes } from 'node:crypto'

import { afterEach, describe, expect, it } from 'vitest'

import { passes } from '../../src/modules/ssh/routes.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'
import { errorCodes } from '../support/vault.mts'

/**
 * The SSH operations over the real Koa and Apollo stack and a fake PostgreSQL: what a statement sequence shows and a real
 * database cannot (the lock of a route, one transaction, the number of statements, the guards against rows this service never
 * writes). What the operations do is the integration test's.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

const RING = { current: 1, keys: new Map([[1, randomBytes(32)]]) }

async function start(rows: (sql: string) => Record<string, unknown>[] = () => [], failsOn?: RegExp): Promise<TestApp> {
  running = await startTestApp({ db: { rows, ...(failsOn === undefined ? {} : { failsOn }) }, masterKeyRing: RING })

  return running
}

const ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const USER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const OTHER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
const WHEN = new Date('2026-11-30T10:00:00.000Z')

const SERVER = {
  id: ID,
  id_datacenter: OTHER_ID,
  name: 'web1',
  notes: null,
  created_at: WHEN,
  updated_at: WHEN,
  datacenter_name: 'home'
}

const ENDPOINT = {
  id_server: ID,
  host: 'web1',
  port: 22,
  knock_sequence: [],
  knock_close_sequence: [],
  knock_delay_ms: null,
  knock_open_seconds: null,
  id_jump_user: USER_ID,
  created_at: WHEN,
  updated_at: WHEN
}

const user = (id: string, username: string) => ({
  id,
  id_server: ID,
  username,
  shell: null,
  notes: null,
  id_password_secret: null,
  created_at: WHEN,
  updated_at: WHEN
})

const LOGIN_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003'
const DROPPED_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0004'

/** A way to log in as the database answers it. */
const way = (id: string, idSshUser: string, position: number, methods = 'password') => ({
  id,
  id_ssh_user: idSshUser,
  position,
  methods,
  id_password_secret: null,
  id_otp_secret: null,
  notes: null,
  created_at: WHEN,
  updated_at: WHEN
})

const hop = (idServer: string, idJumpUser: string | null) => ({
  id_user: USER_ID,
  username: 'jump',
  id_server: idServer,
  server_name: 'bastion',
  host: 'bastion',
  port: 22,
  knock_sequence: [],
  knock_close_sequence: [],
  knock_delay_ms: null,
  id_jump_user: idJumpUser
})

const OPERATIONS: [string, string][] = [
  ['sshJumpUsers', `{ sshJumpUsers(idServer: "${ID}") { idUser } }`],
  ['setSshEndpoint', `mutation { setSshEndpoint(idServer: "${ID}", input: { host: "x" }) { host } }`],
  ['deleteSshEndpoint', `mutation { deleteSshEndpoint(idServer: "${ID}") }`],
  [
    'createSshUser',
    `mutation { createSshUser(input: { idServer: "${ID}", username: "a", logins: [{ methods: [PASSWORD] }] }) { id } }`
  ],
  ['updateSshUser', `mutation { updateSshUser(id: "${ID}", input: {}) { id } }`],
  ['deleteSshUser', `mutation { deleteSshUser(id: "${ID}") }`],
  ['createSshKey', `mutation { createSshKey(idSshUser: "${ID}", input: { kind: KEY, label: "a" }) { id } }`],
  ['updateSshKey', `mutation { updateSshKey(id: "${ID}", input: {}) { id } }`],
  ['deleteSshKey', `mutation { deleteSshKey(id: "${ID}") }`]
]

describe('every operation of the SSH module', () => {
  it.each(OPERATIONS)('%s needs the session: without one nothing reaches PostgreSQL', async (_name, query) => {
    const app = await start()
    const response = await app.post({ query }, { authorization: `Bearer ${TOKEN.replace('access:', 'refresh:')}` })

    expect(response.status).toBe(498)
    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('the writes of an endpoint', () => {
  const LOCK = { sql: 'select pg_advisory_xact_lock($1)', parameters: [4_143_000_001] }

  it.each([
    ['setSshEndpoint', OPERATIONS[1]?.[1]],
    ['deleteSshEndpoint', OPERATIONS[2]?.[1]]
  ])('%s takes the route lock first, in a transaction', async (_name, query) => {
    const app = await start()

    await app.post({ query })

    expect(app.fakeDb.queries[0]).toStrictEqual(LOCK)
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
  })
})

describe('the orders a command and a picker rely on', () => {
  it('offers the users to jump through by server name, then username, ignoring case, ties by id', async () => {
    const app = await start()

    await app.post({ query: OPERATIONS[0]?.[1] })

    expect(app.fakeDb.statements.find((sql) => sql.includes('"datacenter_name"'))).toContain(
      'order by lower("qpanel"."server"."name"), "qpanel"."server"."id", lower("qpanel"."ssh_user"."username"), "qpanel"."ssh_user"."id"'
    )
  })

  it('reads the key files of a hop by label, ignoring case, ties by id', async () => {
    const app = await start((sql) => {
      if (sql.includes('inner join "qpanel"."ssh_access"')) return [hop(OTHER_ID, null)]
      if (sql.includes('from "qpanel"."ssh_access"')) return [ENDPOINT]

      return sql.includes('"qpanel"."ssh_key"') ? [] : [SERVER]
    })

    await app.post({ query: `{ server(id: "${ID}") { sshEndpoint { jumps { keyLocations } } } }` })

    expect(app.fakeDb.queries.slice(-2)).toStrictEqual([
      {
        sql: 'select "location" from "qpanel"."ssh_key" where "id_ssh_user" = $1 and "location" is not null order by lower("label"), "id"',
        parameters: [USER_ID]
      },
      {
        sql: 'select "qpanel"."ssh_identity"."location" from "qpanel"."ssh_user_identity" inner join "qpanel"."ssh_identity" on "qpanel"."ssh_identity"."id" = "qpanel"."ssh_user_identity"."id_ssh_identity" where "qpanel"."ssh_user_identity"."id_ssh_user" = $1 and "qpanel"."ssh_identity"."location" is not null order by lower("qpanel"."ssh_identity"."label"), "qpanel"."ssh_identity"."id"',
        parameters: [USER_ID]
      }
    ])
  })

  it('names the files of a hop once: those of its own keys first, then those of its shared identities', async () => {
    const app = await start((sql) => {
      if (sql.includes('inner join "qpanel"."ssh_access"')) return [hop(OTHER_ID, null)]
      if (sql.includes('from "qpanel"."ssh_access"')) return [ENDPOINT]
      if (sql.includes('from "qpanel"."ssh_key"')) return [{ location: '~/.ssh/own' }, { location: '~/.ssh/both' }]

      return sql.includes('from "qpanel"."ssh_user_identity"')
        ? [{ location: '~/.ssh/both' }, { location: '~/.ssh/shared' }]
        : [SERVER]
    })
    const response = await app.post({ query: `{ server(id: "${ID}") { sshEndpoint { jumps { keyLocations } } } }` })

    expect(response.json()).toStrictEqual({
      data: { server: { sshEndpoint: { jumps: [{ keyLocations: ['~/.ssh/own', '~/.ssh/both', '~/.ssh/shared'] }] } } }
    })
  })
})

describe('updateSshKey', () => {
  it.each(['pin: "1"', 'certificate: "x-cert-v01@openssh.com AAAA"'])(
    'refuses %s for a plain key after the one read, and writes nothing',
    async (field) => {
      const app = await start(() => [
        { kind: 'key', id_private_key_secret: null, id_passphrase_secret: null, id_pin_secret: null }
      ])
      const response = await app.post({ query: `mutation { updateSshKey(id: "${ID}", input: { ${field} }) { id } }` })

      expect(errorCodes(response)).toStrictEqual(['BAD_USER_INPUT'])
      expect(app.fakeDb.statements).toHaveLength(1)
      expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    }
  )
})

describe('createSshUser', () => {
  it('rolls the whole user back when a key cannot be written', async () => {
    const app = await start((sql) => {
      if (sql.startsWith('select uuidv7()')) return [{ id: OTHER_ID }]
      if (sql.startsWith('insert into "qpanel"."ssh_user"')) return [user(USER_ID, 'a')]

      return sql.startsWith('select "id"') ? [{ id: ID }] : []
    }, /^insert into "qpanel"."ssh_key"/u)
    const response = await app.post({
      query: `mutation { createSshUser(input: { idServer: "${ID}", username: "a",
        logins: [{ methods: [PASSWORD], password: "made-up" }], keys: [{ kind: KEY, label: "a" }] }) { id } }`
    })

    expect(errorCodes(response)).toStrictEqual(['INTERNAL_SERVER_ERROR'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
    expect(app.fakeDb.statements.some((sql) => sql.startsWith('insert into "qpanel"."secret"'))).toBe(true)
    expect(response.text).not.toContain('made-up')
  })
})

describe('updateSshUser', () => {
  /** A user with the ways `LOGIN_ID` and `DROPPED_ID`. */
  const answering = (sql: string) => {
    if (sql.includes('"qpanel"."ssh_login"')) {
      if (sql.startsWith('select "id", "id_password_secret"')) {
        return [way(LOGIN_ID, USER_ID, 0), way(DROPPED_ID, USER_ID, 1, 'publickey')]
      }

      return [{ id: LOGIN_ID }]
    }

    return [user(USER_ID, 'a')]
  }
  const update = (input: string) => `mutation { updateSshUser(id: "${USER_ID}", input: ${input}) { id } }`
  /** The verb and the table of every statement, and whether it holds the row. */
  const steps = (app: TestApp) =>
    app.fakeDb.statements.map((sql) => {
      const verb = sql.split(' ')[0]
      const table = /(?:from|into|update) "qpanel"\."(\w+)"/u.exec(sql)?.[1]

      return `${verb} ${table}${sql.endsWith(' for update') ? ' for update' : ''}`
    })

  it('holds the user, deletes the ways no entry names, then writes the ways of the input and the user, in one transaction', async () => {
    const app = await start(answering)
    const response = await app.post({
      query: update(`{ logins: [{ id: "${LOGIN_ID}", methods: [PASSWORD] }, { methods: [PUBLICKEY] }] }`)
    })

    expect(errorCodes(response)).toStrictEqual([])
    expect(steps(app)).toStrictEqual([
      'select ssh_user for update',
      'select ssh_login',
      'delete ssh_login',
      'update ssh_login',
      'insert ssh_login',
      'update ssh_user'
    ])
    expect(app.fakeDb.queries[2]?.parameters).toStrictEqual([DROPPED_ID])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'commit'])
  })

  it('deletes nothing when every way stays', async () => {
    const app = await start(answering)

    await app.post({
      query: update(`{ logins: [{ id: "${DROPPED_ID}", methods: [PUBLICKEY] }, { id: "${LOGIN_ID}", methods: [PASSWORD] }] }`)
    })

    expect(steps(app)).toStrictEqual([
      'select ssh_user for update',
      'select ssh_login',
      'update ssh_login',
      'update ssh_login',
      'update ssh_user'
    ])
  })

  it('leaves the ways alone for an input that names none', async () => {
    const app = await start(answering)

    await app.post({ query: update('{}') })

    expect(steps(app)).toStrictEqual(['select ssh_user for update', 'update ssh_user'])
  })

  it('stores a first account password before the user that names it', async () => {
    const app = await start((sql) => (sql.startsWith('select uuidv7()') ? [{ id: OTHER_ID }] : answering(sql)))
    const response = await app.post({ query: update('{ password: "made-up" }') })

    expect(errorCodes(response)).toStrictEqual([])
    expect(steps(app).slice(-2)).toStrictEqual(['insert secret', 'update ssh_user'])
    expect(response.text).not.toContain('made-up')
  })

  it('removes the account password after the user stops naming it', async () => {
    const app = await start((sql) =>
      sql.startsWith('select "id_password_secret"') ? [{ id_password_secret: OTHER_ID }] : answering(sql)
    )
    const response = await app.post({ query: update('{ password: null }') })

    expect(errorCodes(response)).toStrictEqual([])
    expect(steps(app)).toStrictEqual(['select ssh_user for update', 'update ssh_user', 'delete secret'])
  })

  it('refuses a way the user does not have after the two reads, and writes nothing', async () => {
    const app = await start(answering)
    const response = await app.post({ query: update(`{ logins: [{ id: "${OTHER_ID}", methods: [PASSWORD] }] }`) })

    expect(errorCodes(response)).toStrictEqual(['BAD_USER_INPUT'])
    expect(steps(app)).toStrictEqual(['select ssh_user for update', 'select ssh_login'])
    expect(app.fakeDb.transactions).toStrictEqual(['begin', 'rollback'])
  })
})

describe('Server.sshUsers', () => {
  const QUERY = `{ server(id: "${ID}") { sshUsers { username logins { methods } keys { label } } } }`

  it('reads the users, their ways, their keys and their identities, one statement each, whatever their number', async () => {
    const app = await start((sql) => {
      if (sql.includes('"qpanel"."ssh_user"')) return [user(USER_ID, 'a'), user(OTHER_ID, 'b')]
      if (sql.includes('"qpanel"."ssh_login"')) {
        return [way(LOGIN_ID, OTHER_ID, 0, 'publickey'), way(DROPPED_ID, USER_ID, 0), way(ID, OTHER_ID, 1)]
      }

      return sql.includes('"qpanel"."ssh_key"') ? [] : [SERVER]
    })

    expect((await app.post({ query: QUERY })).json()).toStrictEqual({
      data: {
        server: {
          sshUsers: [
            { username: 'a', logins: [{ methods: ['PASSWORD'] }], keys: [] },
            { username: 'b', logins: [{ methods: ['PUBLICKEY'] }, { methods: ['PASSWORD'] }], keys: [] }
          ]
        }
      }
    })
    expect(app.fakeDb.queries.slice(1)).toStrictEqual([
      {
        sql: 'select * from "qpanel"."ssh_user" where "id_server" = $1 order by lower("username"), "id"',
        parameters: [ID]
      },
      {
        sql: 'select * from "qpanel"."ssh_login" where "id_ssh_user" in ($1, $2) order by "position"',
        parameters: [USER_ID, OTHER_ID]
      },
      {
        sql: 'select * from "qpanel"."ssh_key" where "id_ssh_user" in ($1, $2) order by lower("label"), "id"',
        parameters: [USER_ID, OTHER_ID]
      },
      {
        sql: expect.stringContaining(
          'where "link"."id_ssh_user" in ($1, $2) order by lower("qpanel"."ssh_identity"."label")'
        ) as string,
        parameters: [USER_ID, OTHER_ID]
      }
    ])
  })

  it('asks for no way, key or identity when there is no user', async () => {
    const app = await start((sql) => (sql.includes('"qpanel"."ssh_user"') ? [] : [SERVER]))

    await app.post({ query: QUERY })

    expect(app.fakeDb.statements).toHaveLength(2)
  })
})

describe('SshEndpoint.jumps over rows this service never writes', () => {
  const QUERY = `{ server(id: "${ID}") { sshEndpoint { jumps { idServer } } } }`

  const answering = (hops: Record<string, unknown>[]) => (sql: string) => {
    if (sql.includes('inner join "qpanel"."ssh_access"')) return hops.splice(0, 1)
    if (sql.includes('from "qpanel"."ssh_access"')) return [ENDPOINT]

    return sql.includes('"qpanel"."ssh_key"') ? [] : [SERVER]
  }

  it('ends the walk at a hop with no row', async () => {
    const app = await start(answering([hop(OTHER_ID, USER_ID)]))

    expect((await app.post({ query: QUERY })).json()).toStrictEqual({
      data: { server: { sshEndpoint: { jumps: [{ idServer: OTHER_ID }] } } }
    })
  })

  it('ends the walk at a server it has passed', async () => {
    const hops = [hop(OTHER_ID, USER_ID), hop(OTHER_ID, USER_ID)]
    const app = await start(answering(hops))

    expect((await app.post({ query: QUERY })).json()).toStrictEqual({
      data: { server: { sshEndpoint: { jumps: [{ idServer: OTHER_ID }] } } }
    })
    expect(hops).toStrictEqual([])
  })
})

describe('passes', () => {
  const vias = new Map([
    ['a', null],
    ['b', 'a'],
    ['c', 'b'],
    ['x', 'y'],
    ['y', 'x']
  ])

  it.each([
    ['a', 'a', true],
    ['c', 'a', true],
    ['c', 'b', true],
    ['a', 'c', false],
    ['b', 'c', false],
    ['unknown', 'a', false],
    ['unknown', 'unknown', true],
    ['x', 'y', true],
    ['x', 'a', false]
  ])('from %s through %s is %s', (from, through, expected) => {
    expect(passes(vias, from, through)).toBe(expected)
  })
})
