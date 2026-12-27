import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'

/**
 * The server operations over the real Koa and Apollo stack and a fake PostgreSQL: the SQL each one sends, the order of the
 * checks, what the service says to the client.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

async function start(config: Parameters<typeof startTestApp>[0] = {}): Promise<TestApp> {
  running = await startTestApp(config)

  return running
}

const ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const DATACENTER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0009'
const PROVIDER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0007'
const CREATED = new Date('2026-11-28T10:00:00.123Z')
const UPDATED = new Date('2026-11-28T11:30:00.456Z')

const ROW = {
  id: ID,
  id_datacenter: DATACENTER_ID,
  name: 'web1',
  notes: 'rack 3',
  public_ipv4: ['203.0.113.5', '203.0.113.6'],
  public_ipv6: ['2001:db8::5'],
  private_ipv4: ['10.0.0.5'],
  private_ipv6: [],
  floating_ips: ['203.0.113.9', '2001:db8::9'],
  created_at: CREATED,
  updated_at: UPDATED,
  datacenter_name: 'Hetzner FSN1'
}

const FIELDS =
  'id idDatacenter datacenterName name notes publicIpv4 publicIpv6 privateIpv4 privateIpv6 floatingIps createdAt updatedAt'
const EXPECTED = {
  id: ID,
  idDatacenter: DATACENTER_ID,
  datacenterName: 'Hetzner FSN1',
  name: 'web1',
  notes: 'rack 3',
  publicIpv4: ['203.0.113.5', '203.0.113.6'],
  publicIpv6: ['2001:db8::5'],
  privateIpv4: ['10.0.0.5'],
  privateIpv6: [],
  floatingIps: ['203.0.113.9', '2001:db8::9'],
  createdAt: '2026-11-28T10:00:00.123Z',
  updatedAt: '2026-11-28T11:30:00.456Z'
}

const JOINED =
  'from "qpanel"."server" inner join "qpanel"."datacenter" on "qpanel"."datacenter"."id" = "qpanel"."server"."id_datacenter"'
const SELECTED = `select "qpanel"."server".*, "qpanel"."datacenter"."name" as "datacenter_name" ${JOINED}`
const DEFAULT_ORDER =
  'order by lower("qpanel"."datacenter"."name") asc nulls last, lower("qpanel"."server"."name") asc nulls last, "qpanel"."server"."id" asc'

const PARENT = /^select "name" from "qpanel"."datacenter"/u
const INSERT = /^insert into "qpanel"."server"/u
const UPDATE = /^update "qpanel"."server"/u
const DELETE = /^delete from "qpanel"."server"/u
const READ = /^select "qpanel"."server"\.\*/u

/** What the fake PostgreSQL answers: the first entry whose pattern the statement matches, no rows when none does. */
function answering(...entries: [RegExp, Record<string, unknown>[]][]): (sql: string) => Record<string, unknown>[] {
  return (sql) => entries.find(([pattern]) => pattern.test(sql))?.[1] ?? []
}

const listed = (sql: string): Record<string, unknown>[] => (sql.includes('count(') ? [{ total: '7' }] : [ROW])

const CREATE = `mutation ($input: ServerInput!) { createServer(input: $input) { ${FIELDS} } }`
const UPDATE_MUTATION = `mutation ($id: ID!, $input: ServerUpdateInput!) { updateServer(id: $id, input: $input) { ${FIELDS} } }`

/** Every operation of the module, with variables that pass every check, so that a refusal can only be the session's. */
const OPERATIONS: [string, string][] = [
  ['servers', '{ servers { total } }'],
  ['server', `{ server(id: "${ID}") { id } }`],
  ['createServer', `mutation { createServer(input: { idDatacenter: "${DATACENTER_ID}", name: "x" }) { id } }`],
  ['updateServer', `mutation { updateServer(id: "${ID}", input: {}) { id } }`],
  ['deleteServer', `mutation { deleteServer(id: "${ID}") }`]
]

describe('every operation of the server module', () => {
  it.each(OPERATIONS)(
    '%s needs the session: without one it is refused before the body is read and nothing reaches PostgreSQL',
    async (_name, query) => {
      const app = await start()
      const response = await app.post({ query }, { authorization: `Bearer ${TOKEN.replace('access:', 'refresh:')}` })

      expect(response.status).toBe(498)
      expect(app.fakeDb.statements).toEqual([])
    }
  )

  it.each(OPERATIONS)('%s runs with the session', async (_name, query) => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '1' }] : [ROW]) } })

    expect((await app.post({ query })).status).toBe(200)
  })
})

describe('Query.servers over a fake PostgreSQL', () => {
  /** The statement of the page and the statement of the count, in that order. */
  const both = (app: TestApp) => [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))

  it('lists every server by datacenter and name, with the total, when nothing narrows it', async () => {
    const app = await start({ db: { rows: listed } })
    const response = await app.post({ query: `{ servers { total items { ${FIELDS} } } }` })
    const [items, count] = both(app)

    expect(response.json()).toEqual({ data: { servers: { total: 7, items: [EXPECTED] } } })
    expect(items).toEqual({ sql: `${SELECTED} ${DEFAULT_ORDER} limit $1 offset $2`, parameters: [25, 0] })
    expect(count).toEqual({ sql: `select count(*) as "total" ${JOINED}`, parameters: [] })
  })

  it('narrows to one datacenter and searches the two names, escaped, in the page and in the count', async () => {
    const app = await start({ db: { rows: listed } })

    await app.post({
      query: `query ($search: String) { servers(idDatacenter: "${DATACENTER_ID}", search: $search, limit: 10, offset: 20) { total } }`,
      variables: { search: '  100%_x ' }
    })

    const [items, count] = both(app)
    const where =
      'where "qpanel"."server"."id_datacenter" = $1 and ("qpanel"."server"."name" ilike $2 or "qpanel"."datacenter"."name" ilike $3)'
    const parameters = [DATACENTER_ID, '%100\\%\\_x%', '%100\\%\\_x%']

    expect(items).toEqual({
      sql: `${SELECTED} ${where} ${DEFAULT_ORDER} limit $4 offset $5`,
      parameters: [...parameters, 10, 20]
    })
    expect(count).toEqual({ sql: `select count(*) as "total" ${JOINED} ${where}`, parameters })
  })

  it('narrows to the datacenters of one provider, in the page and in the count', async () => {
    const app = await start({ db: { rows: listed } })

    await app.post({ query: `{ servers(idDatacenterProvider: "${PROVIDER_ID}") { total } }` })

    const [items, count] = both(app)
    const where = 'where "qpanel"."datacenter"."id_datacenter_provider" = $1'

    expect(items).toEqual({ sql: `${SELECTED} ${where} ${DEFAULT_ORDER} limit $2 offset $3`, parameters: [PROVIDER_ID, 25, 0] })
    expect(count).toEqual({ sql: `select count(*) as "total" ${JOINED} ${where}`, parameters: [PROVIDER_ID] })
  })

  it.each([
    ['NAME', 'order by lower("qpanel"."server"."name") desc nulls last, "qpanel"."server"."id" desc'],
    ['DATACENTER_NAME', 'order by lower("qpanel"."datacenter"."name") desc nulls last, "qpanel"."server"."id" desc'],
    ['CREATED_AT', 'order by "qpanel"."server"."created_at" desc nulls last, "qpanel"."server"."id" desc'],
    ['UPDATED_AT', 'order by "qpanel"."server"."updated_at" desc nulls last, "qpanel"."server"."id" desc']
  ])('orders by the column %s names', async (field, expected) => {
    const app = await start({ db: { rows: listed } })

    await app.post({ query: `{ servers(sort: [{ field: ${field}, direction: DESC }]) { total } }` })

    expect(app.fakeDb.statements.find((sql) => sql.includes(' order by '))).toContain(expected)
  })

  it('applies two sort entries one after the other', async () => {
    const app = await start({ db: { rows: listed } })

    await app.post({ query: '{ servers(sort: [{ field: NAME }, { field: CREATED_AT, direction: DESC }]) { total } }' })

    expect(app.fakeDb.statements.find((sql) => sql.includes(' order by '))).toContain(
      'order by lower("qpanel"."server"."name") asc nulls last, "qpanel"."server"."created_at" desc nulls last, "qpanel"."server"."id" desc'
    )
  })

  it.each([
    ['a datacenter id that is not a UUID', '{ servers(idDatacenter: "nope") { total } }'],
    ['a provider id that is not a UUID', '{ servers(idDatacenterProvider: "nope") { total } }'],
    ['a limit of 101', '{ servers(limit: 101) { total } }'],
    ['a negative offset', '{ servers(offset: -1) { total } }'],
    ['a sort field twice', '{ servers(sort: [{ field: NAME }, { field: NAME }]) { total } }'],
    ['a search over 200 characters', `{ servers(search: "${'x'.repeat(201)}") { total } }`]
  ])('refuses %s without asking PostgreSQL', async (_label, query) => {
    const app = await start()

    expect((await app.post({ query })).json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('Query.server over a fake PostgreSQL', () => {
  const query = `{ server(id: "${ID}") { ${FIELDS} } }`

  it('reads the server with its datacenter name', async () => {
    const app = await start({ db: { rows: () => [ROW] } })

    expect((await app.post({ query })).json()).toEqual({ data: { server: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([{ sql: `${SELECTED} where "qpanel"."server"."id" = $1`, parameters: [ID] }])
  })

  it('answers NOT_FOUND for a server that is not there, and for an id that is not a UUID without asking PostgreSQL', async () => {
    const app = await start()

    expect((await app.post({ query: '{ server(id: "nope") { id } }' })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toEqual([])
    expect((await app.post({ query })).json()).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
  })
})

describe('Mutation.createServer over a fake PostgreSQL', () => {
  const created = answering([PARENT, [{ name: 'Hetzner FSN1' }]], [INSERT, [ROW]])
  const input = { idDatacenter: DATACENTER_ID, name: ' web1 ', notes: ' rack 3 ' }

  it('finds the datacenter, inserts the server and answers it with the datacenter name', async () => {
    const app = await start({ db: { rows: created } })

    expect((await app.post({ query: CREATE, variables: { input } })).json()).toEqual({ data: { createServer: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'select "name" from "qpanel"."datacenter" where "id" = $1', parameters: [DATACENTER_ID] },
      {
        sql: 'insert into "qpanel"."server" ("name", "notes", "id_datacenter") values ($1, $2, $3) returning *',
        parameters: ['web1', 'rack 3', DATACENTER_ID]
      }
    ])
  })

  it('puts created_at on the day it is given, at the time of day of the insert', async () => {
    const app = await start({ db: { rows: created } })

    await app.post({ query: CREATE, variables: { input: { ...input, createdOn: '2024-05-01' } } })

    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'insert into "qpanel"."server" ("name", "notes", "id_datacenter", "created_at") values ($1, $2, $3, ($4::date + (now() at time zone \'UTC\')::time) at time zone \'UTC\') returning *',
      parameters: ['web1', 'rack 3', DATACENTER_ID, '2024-05-01']
    })
  })

  it('inserts the address lists it is given, canonical', async () => {
    const app = await start({ db: { rows: created } })
    const lists = { publicIpv4: ['203.0.113.5'], floatingIps: ['FD00:0::1'] }

    await app.post({ query: CREATE, variables: { input: { ...input, ...lists } } })

    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'insert into "qpanel"."server" ("name", "notes", "public_ipv4", "floating_ips", "id_datacenter") values ($1, $2, $3, $4, $5) returning *',
      parameters: ['web1', 'rack 3', ['203.0.113.5'], ['fd00::1'], DATACENTER_ID]
    })
  })

  it('answers NOT_FOUND for a datacenter that is not there, and inserts nothing', async () => {
    const app = await start()

    expect((await app.post({ query: CREATE, variables: { input } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toHaveLength(1)
  })

  it('checks the id and the fields before asking PostgreSQL', async () => {
    const app = await start()

    expect((await app.post({ query: CREATE, variables: { input: { ...input, idDatacenter: 'nope' } } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect((await app.post({ query: CREATE, variables: { input: { ...input, name: ' ' } } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
    })
    expect(app.fakeDb.statements).toEqual([])
  })

  it('answers CONFLICT for a name taken in the datacenter, and quotes nothing of the driver', async () => {
    const app = await start({
      db: {
        rows: created,
        failsOn: INSERT,
        failure: Object.assign(new Error('duplicate key value violates "server_id_datacenter_name_unique"'), { code: '23505' })
      }
    })
    const response = await app.post({ query: CREATE, variables: { input } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'CONFLICT' } }] })
    expect(response.text).not.toContain('server_id_datacenter_name_unique')
    expect(app.reported).toEqual([])
  })
})

describe('Mutation.updateServer over a fake PostgreSQL', () => {
  const updated = answering([UPDATE, [{ id: ID }]], [READ, [ROW]])

  it('sets what the input names, touches updated_at and reads the server again', async () => {
    const app = await start({ db: { rows: updated } })
    const response = await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { name: ' web1 ', notes: null } } })

    expect(response.json()).toEqual({ data: { updateServer: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      {
        sql: 'update "qpanel"."server" set "name" = $1, "notes" = $2, "updated_at" = now() where "id" = $3 returning "id"',
        parameters: ['web1', null, ID]
      },
      { sql: `${SELECTED} where "qpanel"."server"."id" = $1`, parameters: [ID] }
    ])
  })

  it('moves created_at to the day it is given, keeping its time of day', async () => {
    const app = await start({ db: { rows: updated } })

    await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { createdOn: '2024-05-01' } } })

    expect(app.fakeDb.queries[0]).toEqual({
      sql: 'update "qpanel"."server" set "created_at" = ($1::date + ("created_at" at time zone \'UTC\')::time) at time zone \'UTC\', "updated_at" = now() where "id" = $2 returning "id"',
      parameters: ['2024-05-01', ID]
    })
  })

  it('answers NOT_FOUND for a server that is not there, reading nothing after, and for an id that is not a UUID', async () => {
    const app = await start({ db: { rows: answering([READ, [ROW]]) } })

    expect((await app.post({ query: UPDATE_MUTATION, variables: { id: 'nope', input: {} } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toEqual([])
    expect((await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: {} } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toHaveLength(1)
  })

  it('refuses a bad value without asking PostgreSQL', async () => {
    const app = await start()

    expect((await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { name: null } } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
    })
    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('Mutation.deleteServer over a fake PostgreSQL', () => {
  const query = `mutation { deleteServer(id: "${ID}") }`

  it('deletes by id and answers true', async () => {
    const app = await start({ db: { rows: answering([DELETE, [{ id: ID }]]) } })

    expect((await app.post({ query })).json()).toEqual({ data: { deleteServer: true } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'delete from "qpanel"."server" where "id" = $1 returning "id"', parameters: [ID] }
    ])
  })

  it('answers CONFLICT for a server a service runs on', async () => {
    const app = await start({
      db: { failsOn: DELETE, failure: Object.assign(new Error('violates restrict "id_server"'), { code: '23001' }) }
    })

    expect((await app.post({ query })).json()).toMatchObject({ errors: [{ extensions: { code: 'CONFLICT' } }] })
    expect(app.reported).toEqual([])
  })

  it('answers NOT_FOUND for a server that is not there, and for an id that is not a UUID without asking PostgreSQL', async () => {
    const app = await start()

    expect((await app.post({ query })).json()).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    expect((await app.post({ query: 'mutation { deleteServer(id: "nope") }' })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toHaveLength(1)
  })
})
