import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'

/**
 * The database instance operations over the real Koa and Apollo stack and a fake PostgreSQL: the SQL each one sends, the order of
 * the statements and the transactions around them, the rules that join several fields, what the service says to the client.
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
const SECOND = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003'
const DC = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const DC2 = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
const SRV = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0004'
const SRV2 = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0005'
const CREATED = new Date('2026-11-28T10:00:00.123Z')
const UPDATED = new Date('2026-11-28T11:30:00.456Z')

function instanceRow(id = ID, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    engine: 'mongodb',
    name: 'mongo-main',
    version: '8.0',
    topology: 'replica_set',
    replica_set_name: 'rs0',
    environments: ['testing', 'production'],
    tls: true,
    srv_host: null,
    params: { authSource: 'admin' },
    notes: 'n',
    created_at: CREATED,
    updated_at: UPDATED,
    ...extra
  }
}

function nodeRow(id: string, idDbInstance: string, position: number): Record<string, unknown> {
  return {
    id,
    id_db_instance: idDbInstance,
    id_datacenter: DC,
    datacenter_name: 'Hetzner FSN1',
    id_server: SRV,
    node_role: 'primary',
    position,
    created_at: CREATED,
    updated_at: UPDATED
  }
}

function addressRow(idNode: string, host: string | null, port: number | null = null): Record<string, unknown> {
  return { id_db_instance_node: idNode, host, port }
}

function serverRow(id = SRV, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    id_datacenter: DC,
    datacenter_name: 'Hetzner FSN1',
    name: 'db-1',
    notes: null,
    public_ipv4: ['203.0.113.7'],
    public_ipv6: [],
    private_ipv4: ['10.0.0.7'],
    private_ipv6: [],
    floating_ips: [],
    cpu_count: null,
    ram_gb: null,
    monthly_price_cents: null,
    renewal_months: null,
    id_iso_image: null,
    created_at: CREATED,
    updated_at: UPDATED,
    ...extra
  }
}

/** A server with no address of its own. */
const BARE = { public_ipv4: [], private_ipv4: [] }

/** What the fake PostgreSQL answers: the first entry whose pattern the statement matches, no rows when none does. */
function answering(...entries: [RegExp, Record<string, unknown>[]][]): (sql: string) => Record<string, unknown>[] {
  return (sql) => entries.find(([pattern]) => pattern.test(sql))?.[1] ?? []
}

const SERVERS = /^select "qpanel"."server".\*, /u
const INSERT_NODES = /^insert into "qpanel"."db_instance_node" /u
const ADDRESSES = /^select "qpanel"."db_instance_node_address".\*/u
const CURRENT =
  /^select "engine", "topology", "replica_set_name", "srv_host" from "qpanel"."db_instance" where "id" = \$1 for update$/u
const INSERT_INSTANCE = /^insert into "qpanel"."db_instance" /u
const INSTANCE = /^select \* from "qpanel"."db_instance" where "id" = \$1$/u
const NODES = /^select "qpanel"."db_instance_node".\*, /u
const COUNT_NODES = /^select count\(\*\) as "total" from "qpanel"."db_instance_node" /u

const NODES_SQL =
  'select "qpanel"."db_instance_node".*, "qpanel"."datacenter"."name" as "datacenter_name" from "qpanel"."db_instance_node" inner join "qpanel"."datacenter" on "qpanel"."datacenter"."id" = "qpanel"."db_instance_node"."id_datacenter" where "qpanel"."db_instance_node"."id_db_instance" in ($1) order by "qpanel"."db_instance_node"."position", "qpanel"."db_instance_node"."id"'
const ADDRESSES_SQL =
  'select "qpanel"."db_instance_node_address".* from "qpanel"."db_instance_node_address" inner join "qpanel"."db_instance_node" on "qpanel"."db_instance_node"."id" = "qpanel"."db_instance_node_address"."id_db_instance_node" where "qpanel"."db_instance_node"."id_db_instance" in ($1) order by "qpanel"."db_instance_node_address"."position"'
const SERVERS_SQL =
  'select "qpanel"."server".*, "qpanel"."datacenter"."name" as "datacenter_name" from "qpanel"."server" inner join "qpanel"."datacenter" on "qpanel"."datacenter"."id" = "qpanel"."server"."id_datacenter" where "qpanel"."server"."id" in ($1)'

/** The three statements that read the nodes of one instance. */
const READ_NODES = [
  { sql: NODES_SQL, parameters: [ID] },
  { sql: ADDRESSES_SQL, parameters: [ID] },
  { sql: SERVERS_SQL, parameters: [SRV] }
]

/** `select db_instance`, `insert db_instance_node`: the verb and the table of every statement, to compare the order of what was sent. */
function steps(app: TestApp): string[] {
  return app.fakeDb.statements.map((sql) => {
    const table = /(?:from|into|update) "qpanel"\."(\w+)"/u.exec(sql)?.[1]

    return `${sql.split(' ')[0]} ${table}`
  })
}

const FIELDS = `id engine name version topology replicaSetName environments tls srvHost params notes createdAt updatedAt
  nodes { id idDatacenter datacenterName idServer serverName addresses { host port customHost customPort } host port nodeRole position }`
const EXPECTED = {
  id: ID,
  engine: 'MONGODB',
  name: 'mongo-main',
  version: '8.0',
  topology: 'REPLICA_SET',
  replicaSetName: 'rs0',
  environments: ['TESTING', 'PRODUCTION'],
  tls: true,
  srvHost: null,
  params: { authSource: 'admin' },
  notes: 'n',
  createdAt: '2026-11-28T10:00:00.123Z',
  updatedAt: '2026-11-28T11:30:00.456Z',
  nodes: [
    {
      id: SECOND,
      idDatacenter: DC,
      datacenterName: 'Hetzner FSN1',
      idServer: SRV,
      serverName: 'db-1',
      addresses: [{ host: 'a.example.test', port: 27017, customHost: 'a.example.test', customPort: null }],
      host: 'a.example.test',
      port: 27017,
      nodeRole: 'primary',
      position: 0
    }
  ]
}
const CREATE = `mutation ($input: DbInstanceInput!) { createDbInstance(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: DbInstanceUpdateInput!) { updateDbInstance(id: $id, input: $input) { ${FIELDS} } }`

const NODE = { idServer: SRV, addresses: [{ host: 'A.example.test', port: 27_017 }] }
const MONGO = { engine: 'MONGODB', name: 'mongo-main', topology: 'REPLICA_SET', environments: ['PRODUCTION'], nodes: [NODE] }

/** What the statements of a create or an update that finds everything answer. */
const WORKING = answering(
  [SERVERS, [serverRow()]],
  [
    INSERT_NODES,
    [
      { id: SECOND, position: 0 },
      { id: ID, position: 1 }
    ]
  ],
  [ADDRESSES, [addressRow(SECOND, 'a.example.test')]],
  [CURRENT, [{ engine: 'mongodb', topology: 'replica_set', replica_set_name: 'rs0', srv_host: null }]],
  [INSERT_INSTANCE, [{ id: ID }]],
  [INSTANCE, [instanceRow()]],
  [NODES, [nodeRow(SECOND, ID, 0)]],
  [/count\(/u, [{ total: '1' }]],
  [/^select \* from "qpanel"."db_instance"/u, [instanceRow()]],
  [/^delete from "qpanel"."db_instance" /u, [{ id: ID }]]
)

/** Every operation of the module, with variables that pass every check, so that a refusal can only be the session's. */
const OPERATIONS: [string, string][] = [
  ['dbInstances', '{ dbInstances { total } }'],
  ['dbInstance', `{ dbInstance(id: "${ID}") { id } }`],
  [
    'createDbInstance',
    `mutation { createDbInstance(input: { engine: POSTGRES, name: "x", topology: STANDALONE, environments: [TESTING], nodes: [{ idServer: "${SRV}", addresses: [{ host: "db1", port: 5432 }] }] }) { id } }`
  ],
  ['updateDbInstance', `mutation { updateDbInstance(id: "${ID}", input: {}) { id } }`],
  ['deleteDbInstance', `mutation { deleteDbInstance(id: "${ID}") }`]
]

describe('every operation of the database instance module', () => {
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
    const app = await start({ db: { rows: WORKING } })
    const response = await app.post({ query })

    expect(response.status).toBe(200)
    expect(response.json()).not.toHaveProperty('errors')
  })
})

describe('dbInstances over a fake PostgreSQL', () => {
  it('lists a page with the nodes of every instance in it, their addresses and servers read in one statement each, and the total', async () => {
    const app = await start({
      db: {
        rows: answering(
          [/count\(/u, [{ total: '7' }]],
          [NODES, [nodeRow('n2', SECOND, 0), nodeRow('n1', ID, 1), nodeRow('n0', ID, 0), nodeRow('n3', SECOND, 1)]],
          [ADDRESSES, ['n0', 'n1', 'n2', 'n3'].map((id) => addressRow(id, id.replace('n', 'b')))],
          [SERVERS, [serverRow()]],
          [/^select \* from "qpanel"."db_instance"/u, [instanceRow(ID), instanceRow(SECOND, { name: 'other' })]]
        )
      }
    })
    const response = await app.post({
      query: '{ dbInstances(limit: 10, offset: 20) { total items { id name nodes { id host } } } }'
    })

    expect(response.json()).toEqual({
      data: {
        dbInstances: {
          total: 7,
          items: [
            {
              id: ID,
              name: 'mongo-main',
              nodes: [
                { id: 'n1', host: 'b1' },
                { id: 'n0', host: 'b0' }
              ]
            },
            {
              id: SECOND,
              name: 'other',
              nodes: [
                { id: 'n2', host: 'b2' },
                { id: 'n3', host: 'b3' }
              ]
            }
          ]
        }
      }
    })

    const nodes = app.fakeDb.queries.filter((query) => NODES.test(query.sql))

    expect(nodes).toEqual([{ sql: NODES_SQL.replace('($1)', '($1, $2)'), parameters: [ID, SECOND] }])
    expect(app.fakeDb.queries.filter((query) => ADDRESSES.test(query.sql))).toEqual([
      { sql: ADDRESSES_SQL.replace('($1)', '($1, $2)'), parameters: [ID, SECOND] }
    ])
    expect(app.fakeDb.queries.filter((query) => SERVERS.test(query.sql))).toEqual([{ sql: SERVERS_SQL, parameters: [SRV] }])

    const items = app.fakeDb.queries.find((query) => query.sql.startsWith('select * from'))

    expect(items).toEqual({
      sql: 'select * from "qpanel"."db_instance" order by lower("name") asc nulls last, "id" asc limit $1 offset $2',
      parameters: [10, 20]
    })
  })

  it('reads no nodes for an empty page', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '0' }] : []) } })

    expect((await app.post({ query: '{ dbInstances { total items { id } } }' })).json()).toEqual({
      data: { dbInstances: { total: 0, items: [] } }
    })
    expect(steps(app).sort()).toEqual(['select db_instance', 'select db_instance'])
  })

  it('searches the name, the version, the replica set name, the SRV host and the hosts and servers of the nodes, escaped, as parameters', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '0' }] : []) } })

    await app.post({ query: '{ dbInstances(search: "  100%_x\\\\ ") { total } }' })

    const pattern = '%100\\%\\_x\\\\%'
    const [items, count] = [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))
    const where =
      ' where ("qpanel"."db_instance"."name" ilike $1 or "qpanel"."db_instance"."version" ilike $2 or "qpanel"."db_instance"."replica_set_name" ilike $3 or "qpanel"."db_instance"."srv_host" ilike $4 or exists (select "qpanel"."db_instance_node"."id" from "qpanel"."db_instance_node" left join "qpanel"."db_instance_node_address" on "qpanel"."db_instance_node_address"."id_db_instance_node" = "qpanel"."db_instance_node"."id" left join "qpanel"."server" on "qpanel"."server"."id" = "qpanel"."db_instance_node"."id_server" where "qpanel"."db_instance_node"."id_db_instance" = "qpanel"."db_instance"."id" and ("qpanel"."db_instance_node_address"."host" ilike $5 or "qpanel"."server"."name" ilike $6 or array_to_string("qpanel"."server"."private_ipv4" || "qpanel"."server"."public_ipv4" || "qpanel"."server"."private_ipv6" || "qpanel"."server"."public_ipv6" || "qpanel"."server"."floating_ips", \' \') ilike $7)))'

    expect(items).toEqual({
      sql: `select * from "qpanel"."db_instance"${where} order by lower("name") asc nulls last, "id" asc limit $8 offset $9`,
      parameters: [pattern, pattern, pattern, pattern, pattern, pattern, pattern, 25, 0]
    })
    expect(count).toEqual({
      sql: `select count(*) as "total" from "qpanel"."db_instance"${where}`,
      parameters: [pattern, pattern, pattern, pattern, pattern, pattern, pattern]
    })
  })

  it('narrows by engine, by an environment the instance serves and by the datacenter of a node, in the list and in the total', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '0' }] : []) } })

    await app.post({
      query: `{ dbInstances(engine: REDIS, environment: STAGING, idDatacenter: "${DC}") { total } }`
    })

    const [items, count] = [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))
    const where =
      ' where "qpanel"."db_instance"."engine" = $1 and $2 = any("qpanel"."db_instance"."environments") and exists (select "qpanel"."db_instance_node"."id" from "qpanel"."db_instance_node" where "qpanel"."db_instance_node"."id_db_instance" = "qpanel"."db_instance"."id" and "qpanel"."db_instance_node"."id_datacenter" = $3)'

    expect(items).toEqual({
      sql: `select * from "qpanel"."db_instance"${where} order by lower("name") asc nulls last, "id" asc limit $4 offset $5`,
      parameters: ['redis', 'staging', DC, 25, 0]
    })
    expect(count).toEqual({
      sql: `select count(*) as "total" from "qpanel"."db_instance"${where}`,
      parameters: ['redis', 'staging', DC]
    })
  })

  it.each([
    [
      'an engine alone',
      '{ dbInstances(engine: POSTGRES) { total } }',
      'where "qpanel"."db_instance"."engine" = $1 order',
      ['postgres']
    ],
    [
      'an environment alone',
      '{ dbInstances(environment: PRODUCTION) { total } }',
      'where $1 = any("qpanel"."db_instance"."environments") order',
      ['production']
    ],
    [
      'a provider alone',
      `{ dbInstances(idDatacenterProvider: "${DC}") { total } }`,
      'where exists (select "qpanel"."db_instance_node"."id" from "qpanel"."db_instance_node" inner join "qpanel"."datacenter" on "qpanel"."datacenter"."id" = "qpanel"."db_instance_node"."id_datacenter" where "qpanel"."db_instance_node"."id_db_instance" = "qpanel"."db_instance"."id" and "qpanel"."datacenter"."id_datacenter_provider" = $1) order',
      [DC]
    ],
    [
      'null filters',
      '{ dbInstances(engine: null, environment: null, idDatacenter: null, idDatacenterProvider: null) { total } }',
      'db_instance" order',
      []
    ]
  ])('narrows by %s and by nothing else', async (_label, query, fragment, parameters) => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '0' }] : []) } })

    await app.post({ query })

    const items = app.fakeDb.queries.find((q) => q.sql.startsWith('select * from'))

    expect(items?.sql).toContain(fragment)
    expect(items?.parameters).toEqual([...parameters, 25, 0])
  })

  it.each([
    ['NAME', 'order by lower("name") desc nulls last, "id" desc'],
    ['CREATED_AT', 'order by "created_at" desc nulls last, "id" desc'],
    ['UPDATED_AT', 'order by "updated_at" desc nulls last, "id" desc']
  ])('orders by the column %s names, never by a name from the caller', async (field, expected) => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '0' }] : []) } })

    await app.post({ query: `{ dbInstances(sort: { field: ${field}, direction: DESC }) { total } }` })

    expect(app.fakeDb.statements.find((sql) => sql.includes(' order by '))).toContain(expected)

    const refused = await app.post({
      query: '{ dbInstances(sort: { field: "name; drop table db_instance", direction: ASC }) { total } }'
    })

    expect(refused.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_REQUEST' } }] })
  })

  it('refuses a bad argument before PostgreSQL is asked', async () => {
    const app = await start()
    const refusals: [string, string][] = [
      ['a limit of 0', '{ dbInstances(limit: 0) { total } }'],
      ['a limit of 101', '{ dbInstances(limit: 101) { total } }'],
      ['a negative offset', '{ dbInstances(offset: -1) { total } }'],
      ['a datacenter filter that is no UUID', '{ dbInstances(idDatacenter: "nope") { total } }'],
      ['a provider filter that is no UUID', '{ dbInstances(idDatacenterProvider: "nope") { total } }'],
      ['a search over 200 characters', `{ dbInstances(search: "${'x'.repeat(201)}") { total } }`]
    ]

    for (const [label, query] of refusals) {
      expect((await app.post({ query })).json(), label).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    }

    expect(app.fakeDb.statements).toEqual([])
    expect(app.reported).toEqual([])
  })
})

describe('dbInstance over a fake PostgreSQL', () => {
  it('answers the instance with its nodes: the nodes joined to their datacenter and ordered by position, then their addresses and their servers', async () => {
    const app = await start({ db: { rows: WORKING } })
    const response = await app.post({ query: `{ dbInstance(id: "${ID}") { ${FIELDS} } }` })

    expect(response.json()).toEqual({ data: { dbInstance: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'select * from "qpanel"."db_instance" where "id" = $1', parameters: [ID] },
      ...READ_NODES
    ])
  })

  it('answers NOT_FOUND for a missing instance and for text that is no id, without reading nodes', async () => {
    const app = await start()

    expect((await app.post({ query: `{ dbInstance(id: "${ID}") { id } }` })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(steps(app)).toEqual(['select db_instance'])
    expect((await app.post({ query: '{ dbInstance(id: "nope") { id } }' })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(steps(app)).toEqual(['select db_instance'])
  })
})

describe('what a node of an instance listens on', () => {
  const QUERY = `{ dbInstance(id: "${ID}") { nodes { serverName addresses { host port customHost customPort } host port } } }`

  async function nodesOf(
    node: Record<string, unknown>,
    addresses: Record<string, unknown>[],
    server: Record<string, unknown>[],
    engine = 'mongodb'
  ): Promise<unknown> {
    const app = await start({
      db: {
        rows: answering([INSTANCE, [instanceRow(ID, { engine })]], [NODES, [node]], [ADDRESSES, addresses], [SERVERS, server])
      }
    })

    return (await app.post({ query: QUERY })).json()
  }

  const answer = (serverName: string | null, ...addresses: Record<string, unknown>[]) => ({
    data: { dbInstance: { nodes: [{ serverName, addresses, host: addresses[0]?.['host'], port: addresses[0]?.['port'] }] } }
  })
  const listens = (host: string, port: number, customHost: string | null = null, customPort: number | null = null) => ({
    host,
    port,
    customHost,
    customPort
  })
  const NODE_ROW = nodeRow(SECOND, ID, 0)

  it("is the server's private address and the engine's port when nothing is written", async () => {
    expect(await nodesOf(NODE_ROW, [], [serverRow()])).toEqual(answer('db-1', listens('10.0.0.7', 27_017)))
  })

  it('fills each part that was not written, in every address, in order', async () => {
    const written = [addressRow(SECOND, null, 27_018), addressRow(SECOND, 'b.example.test'), addressRow(ID, 'other')]

    expect(await nodesOf(NODE_ROW, written, [serverRow()])).toEqual(
      answer('db-1', listens('10.0.0.7', 27_018, null, 27_018), listens('b.example.test', 27_017, 'b.example.test'))
    )
  })

  it('is port 26379 for a Redis Sentinel', async () => {
    expect(await nodesOf({ ...NODE_ROW, node_role: 'sentinel' }, [], [serverRow()], 'redis')).toEqual(
      answer('db-1', listens('10.0.0.7', 26_379))
    )
  })

  it("is the server's name once the server has no address left", async () => {
    expect(await nodesOf(NODE_ROW, [], [serverRow(SRV, BARE)])).toEqual(answer('db-1', listens('db-1', 27_017)))
  })

  it('is what was written for a node that names no server, and no server is asked for', async () => {
    const node = { ...NODE_ROW, id_server: null }

    expect(await nodesOf(node, [addressRow(SECOND, 'old.example.test', 5)], [])).toEqual(
      answer(null, listens('old.example.test', 5, 'old.example.test', 5))
    )
    expect(await nodesOf(node, [], [])).toEqual(answer(null, listens('', 27_017)))
    expect(running?.fakeDb.queries.some((query) => SERVERS.test(query.sql))).toBe(false)
  })
})

describe('createDbInstance over a fake PostgreSQL', () => {
  const INSERT_NODES_SQL =
    'insert into "qpanel"."db_instance_node" ("id_server", "node_role", "id_datacenter", "id_db_instance", "position") values ($1, $2, $3, $4, $5), ($6, $7, $8, $9, $10) returning "id", "position"'
  const INSERT_ADDRESSES_SQL =
    'insert into "qpanel"."db_instance_node_address" ("host", "port", "id_db_instance_node", "position") values ($1, $2, $3, $4), ($5, $6, $7, $8), ($9, $10, $11, $12)'

  it('reads the servers, inserts the instance, its nodes and their addresses, all in one transaction, and answers the stored instance', async () => {
    const app = await start({ db: { rows: WORKING } })
    const response = await app.post({
      query: CREATE,
      variables: {
        input: {
          ...MONGO,
          name: ' mongo-main ',
          replicaSetName: 'rs0',
          tls: true,
          params: { authSource: 'admin' },
          nodes: [
            { ...NODE, nodeRole: 'primary' },
            { idServer: SRV.toUpperCase(), addresses: [{ host: ' ', port: 27_018 }, { host: 'b.example.test' }] }
          ]
        }
      }
    })

    expect(response.json()).toEqual({ data: { createDbInstance: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      { sql: SERVERS_SQL, parameters: [SRV] },
      {
        sql: 'insert into "qpanel"."db_instance" ("topology", "replica_set_name", "tls", "params", "engine", "name", "environments") values ($1, $2, $3, $4, $5, $6, $7) returning "id"',
        parameters: ['replica_set', 'rs0', true, '{"authSource":"admin"}', 'mongodb', 'mongo-main', ['production']]
      },
      { sql: INSERT_NODES_SQL, parameters: [SRV, 'primary', DC, ID, 0, SRV, null, DC, ID, 1] },
      {
        sql: INSERT_ADDRESSES_SQL,
        parameters: ['a.example.test', 27_017, SECOND, 0, null, 27_018, ID, 0, 'b.example.test', null, ID, 1]
      },
      { sql: 'select * from "qpanel"."db_instance" where "id" = $1', parameters: [ID] },
      ...READ_NODES
    ])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('writes no address for a node on the defaults alone', async () => {
    const app = await start({ db: { rows: WORKING } })

    await app.post({ query: CREATE, variables: { input: { ...MONGO, nodes: [{ idServer: SRV }] } } })

    expect(steps(app).slice(0, 4)).toEqual([
      'select server',
      'insert db_instance',
      'insert db_instance_node',
      'select db_instance'
    ])
  })

  it('asks for each server once, however many nodes are on it, and writes its datacenter on each', async () => {
    const app = await start({
      db: {
        rows: answering([SERVERS, [serverRow(), serverRow(SRV2, { id_datacenter: DC2 })]], [INSERT_INSTANCE, [{ id: ID }]])
      }
    })

    await app.post({
      query: CREATE,
      variables: { input: { ...MONGO, nodes: [{ idServer: SRV }, { idServer: SRV2 }, { idServer: SRV }] } }
    })

    expect(app.fakeDb.queries[0]).toEqual({ sql: SERVERS_SQL.replace('($1)', '($1, $2)'), parameters: [SRV, SRV2] })
    expect(app.fakeDb.queries[2]?.parameters).toEqual([SRV, null, DC, ID, 0, SRV2, null, DC2, ID, 1, SRV, null, DC, ID, 2])
  })

  it.each([
    ['no list of addresses', {}],
    ['an empty list of addresses', { addresses: [] }],
    ['an address with a port and no host', { addresses: [{ host: 'a' }, { port: 5 }] }]
  ])('refuses a node with %s on a server that has no address', async (_label, node) => {
    const app = await start({ db: { rows: answering([SERVERS, [serverRow(SRV, BARE)]]) } })
    const response = await app.post({
      query: CREATE,
      variables: { input: { ...MONGO, nodes: [{ idServer: SRV, ...node }] } }
    })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(steps(app)).toEqual(['select server'])
  })

  it('takes a node with a host in every address on a server that has no address', async () => {
    const app = await start({
      db: { rows: answering([SERVERS, [serverRow(SRV, BARE)]], [INSERT_INSTANCE, [{ id: ID }]], [INSTANCE, [instanceRow()]]) }
    })
    const response = await app.post({ query: CREATE, variables: { input: MONGO } })

    expect(response.json()).not.toHaveProperty('errors')
  })

  it('writes the columns the input names and nothing else', async () => {
    const app = await start({ db: { rows: WORKING } })

    await app.post({
      query: CREATE,
      variables: {
        input: {
          engine: 'POSTGRES',
          name: 'pg',
          topology: 'STANDALONE',
          environments: ['STAGING', 'DEVELOPMENT'],
          nodes: [NODE]
        }
      }
    })

    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'insert into "qpanel"."db_instance" ("topology", "engine", "name", "environments") values ($1, $2, $3, $4) returning "id"',
      parameters: ['standalone', 'postgres', 'pg', ['development', 'staging']]
    })
  })

  it('refuses a server that does not exist with BAD_USER_INPUT, inserts nothing and rolls back', async () => {
    const app = await start({ db: { rows: answering([SERVERS, []]) } })
    const response = await app.post({ query: CREATE, variables: { input: MONGO } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(steps(app)).toEqual(['select server'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
  })

  it('refuses a node list that names one server that is there and one that is not', async () => {
    const app = await start({ db: { rows: answering([SERVERS, [serverRow()]]) } })
    const response = await app.post({
      query: CREATE,
      variables: { input: { ...MONGO, nodes: [NODE, { ...NODE, idServer: SRV2 }] } }
    })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(steps(app)).toEqual(['select server'])
  })

  it('asks for nothing from PostgreSQL when a rule refuses the input first', async () => {
    const app = await start()
    const refusals: [string, Record<string, unknown>][] = [
      ['a blank name', { name: '  ' }],
      ['a topology the engine does not have', { engine: 'REDIS', topology: 'SHARDED' }],
      ['a replica set name on a Redis replica set', { engine: 'REDIS', replicaSetName: 'mymaster' }],
      ['an SRV host on an engine that is not MongoDB', { engine: 'POSTGRES', srvHost: 's.example.test' }],
      ['no environment', { environments: [] }],
      ['an environment named twice', { environments: ['STAGING', 'STAGING'] }],
      ['a replica set name on a standalone instance', { topology: 'STANDALONE', replicaSetName: 'rs0' }],
      ['no node', { nodes: [] }],
      ['two nodes on a standalone instance', { topology: 'STANDALONE', nodes: [NODE, NODE] }],
      ['a node with a bad port', { nodes: [{ idServer: SRV, addresses: [{ port: 0 }] }] }],
      ['a node with a bad server id', { nodes: [{ ...NODE, idServer: 'nope' }] }],
      ['a node with a URL for a host', { nodes: [{ idServer: SRV, addresses: [{ host: 'https://db1' }] }] }],
      ['nested params', { params: { a: { b: 1 } } }],
      ['null params', { params: null }],
      ['a null tls', { tls: null }]
    ]

    for (const [label, change] of refusals) {
      const response = await app.post({ query: CREATE, variables: { input: { ...MONGO, ...change } } })

      expect(response.json(), label).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    }

    expect(app.fakeDb.statements).toEqual([])
    expect(app.reported).toEqual([])
  })

  it('takes params given as a literal in the document as well as a variable', async () => {
    const app = await start({ db: { rows: WORKING } })

    await app.post({
      query: `mutation { createDbInstance(input: { engine: POSTGRES, name: "pg", topology: STANDALONE, environments: [PRODUCTION, TESTING], params: { sslmode: "require", pool: 5, on: true }, nodes: [{ idServer: "${SRV}", addresses: [{ host: "db1", port: 5432 }] }] }) { id } }`
    })

    expect(app.fakeDb.queries[1]?.parameters).toEqual([
      'standalone',
      '{"sslmode":"require","pool":5,"on":true}',
      'postgres',
      'pg',
      ['testing', 'production']
    ])
  })

  it.each([
    ['23505', 'CONFLICT'],
    ['23514', 'BAD_USER_INPUT']
  ])('answers a driver error with SQLSTATE %s as %s, rolls back and reports nothing', async (code, expected) => {
    const app = await start({
      db: {
        rows: WORKING,
        failsOn: INSERT_INSTANCE,
        failure: Object.assign(new Error('duplicate key value violates "db_instance_name_unique"'), { code })
      }
    })
    const response = await app.post({ query: CREATE, variables: { input: MONGO } })

    expect(response.json()).toEqual({
      data: null,
      errors: [{ message: expect.any(String) as string, extensions: { code: expected } }]
    })
    expect(response.text).not.toContain('db_instance_name_unique')
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
    expect(app.reported).toEqual([])
  })
})

describe('updateDbInstance over a fake PostgreSQL', () => {
  it('reads the instance, writes the columns the input names with updated_at, and answers the stored instance, in one transaction', async () => {
    const app = await start({ db: { rows: WORKING } })
    const response = await app.post({
      query: UPDATE,
      variables: {
        id: ID,
        input: {
          name: ' renamed ',
          version: null,
          tls: false,
          params: { a: 1 },
          environments: ['PRODUCTION', 'DEVELOPMENT'],
          srvHost: 'S.example.test',
          notes: ' n '
        }
      }
    })

    expect(response.json()).toEqual({ data: { updateDbInstance: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      {
        sql: 'select "engine", "topology", "replica_set_name", "srv_host" from "qpanel"."db_instance" where "id" = $1 for update',
        parameters: [ID]
      },
      {
        sql: 'update "qpanel"."db_instance" set "version" = $1, "tls" = $2, "srv_host" = $3, "params" = $4, "notes" = $5, "name" = $6, "environments" = $7, "updated_at" = now() where "id" = $8',
        parameters: [null, false, 's.example.test', '{"a":1}', 'n', 'renamed', ['development', 'production'], ID]
      },
      { sql: 'select * from "qpanel"."db_instance" where "id" = $1', parameters: [ID] },
      ...READ_NODES
    ])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('touches updated_at for an input that names nothing, and leaves the nodes alone', async () => {
    const app = await start({ db: { rows: WORKING } })

    await app.post({ query: UPDATE, variables: { id: ID, input: {} } })

    expect(steps(app)).toEqual([
      'select db_instance',
      'update db_instance',
      'select db_instance',
      'select db_instance_node',
      'select db_instance_node_address',
      'select server'
    ])
    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'update "qpanel"."db_instance" set "updated_at" = now() where "id" = $1',
      parameters: [ID]
    })
  })

  it('replaces the node list when it is named: the servers are read, the old nodes deleted, the new ones written by position', async () => {
    const app = await start({ db: { rows: WORKING } })

    await app.post({
      query: UPDATE,
      variables: {
        id: ID,
        input: {
          nodes: [
            { ...NODE, nodeRole: 'primary' },
            { idServer: SRV, addresses: [{ host: 'B.example.test', port: 27_018 }] }
          ]
        }
      }
    })

    expect(app.fakeDb.queries.slice(0, 6)).toEqual([
      {
        sql: 'select "engine", "topology", "replica_set_name", "srv_host" from "qpanel"."db_instance" where "id" = $1 for update',
        parameters: [ID]
      },
      { sql: SERVERS_SQL, parameters: [SRV] },
      { sql: 'delete from "qpanel"."db_instance_node" where "id_db_instance" = $1', parameters: [ID] },
      {
        sql: 'insert into "qpanel"."db_instance_node" ("id_server", "node_role", "id_datacenter", "id_db_instance", "position") values ($1, $2, $3, $4, $5), ($6, $7, $8, $9, $10) returning "id", "position"',
        parameters: [SRV, 'primary', DC, ID, 0, SRV, null, DC, ID, 1]
      },
      {
        sql: 'insert into "qpanel"."db_instance_node_address" ("host", "port", "id_db_instance_node", "position") values ($1, $2, $3, $4), ($5, $6, $7, $8)',
        parameters: ['a.example.test', 27_017, SECOND, 0, 'b.example.test', 27_018, ID, 0]
      },
      { sql: 'update "qpanel"."db_instance" set "updated_at" = now() where "id" = $1', parameters: [ID] }
    ])
  })

  it('refuses a server that does not exist, keeps the old nodes and rolls back', async () => {
    const app = await start({
      db: {
        rows: answering([CURRENT, [{ engine: 'mongodb', topology: 'replica_set', replica_set_name: null, srv_host: null }]])
      }
    })
    const response = await app.post({ query: UPDATE, variables: { id: ID, input: { nodes: [NODE] } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(steps(app)).toEqual(['select db_instance', 'select server'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
  })

  it('answers NOT_FOUND for an instance that is not there, and writes nothing', async () => {
    const app = await start()
    const response = await app.post({ query: UPDATE, variables: { id: ID, input: { nodes: [NODE], name: 'x' } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    expect(steps(app)).toEqual(['select db_instance'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
  })

  it('answers NOT_FOUND for text that is no id, and asks for nothing', async () => {
    const app = await start()

    expect((await app.post({ query: UPDATE, variables: { id: 'nope', input: {} } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toEqual([])
  })

  it('refuses a bad input before PostgreSQL is asked, the engine rules aside (they need the row)', async () => {
    const app = await start()
    const refusals: [string, Record<string, unknown>][] = [
      ['a null name', { name: null }],
      ['a null topology', { topology: null }],
      ['null environments', { environments: null }],
      ['an empty list of environments', { environments: [] }],
      ['an environment named twice', { environments: ['TESTING', 'TESTING'] }],
      ['a null tls', { tls: null }],
      ['null params', { params: null }],
      ['null nodes', { nodes: null }],
      ['no node', { nodes: [] }],
      ['a bad host', { nodes: [{ idServer: SRV, addresses: [{ host: 'a b' }] }] }],
      ['a bad SRV host', { srvHost: 'a b' }],
      ['an array for params', { params: [1] }]
    ]

    for (const [label, input] of refusals) {
      const response = await app.post({ query: UPDATE, variables: { id: ID, input } })

      expect(response.json(), label).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    }

    expect(app.fakeDb.statements).toEqual([])
  })

  describe('the rules that join several fields are applied to the instance as it would be after the update', () => {
    const current = (engine: string, topology: string, replicaSetName: string | null, srvHost: string | null = null) =>
      answering(
        [CURRENT, [{ engine, topology, replica_set_name: replicaSetName, srv_host: srvHost }]],
        [COUNT_NODES, [{ total: '1' }]],
        [INSTANCE, [instanceRow()]]
      )

    async function updateWith(
      row: ReturnType<typeof current>,
      input: Record<string, unknown>
    ): Promise<{ app: TestApp; response: ReturnType<TestApp['post']> extends Promise<infer R> ? R : never }> {
      const app = await start({ db: { rows: row } })

      return { app, response: await app.post({ query: UPDATE, variables: { id: ID, input } }) }
    }

    it.each([
      ['a topology of the instance engine', 'mongodb', 'standalone', null, { topology: 'SHARDED' }],
      ['a replica set name that goes with a MongoDB replica set', 'mongodb', 'replica_set', null, { replicaSetName: 'rs1' }],
      ['a new topology and no replica set name to go with it', 'redis', 'standalone', null, { topology: 'CLUSTER' }],
      [
        'a replica set name cleared in the same call as the topology',
        'mongodb',
        'replica_set',
        'rs0',
        { topology: 'SHARDED', replicaSetName: null }
      ],
      [
        'a replica set name given in the same call as the topology',
        'mongodb',
        'standalone',
        null,
        { topology: 'REPLICA_SET', replicaSetName: 'rs0' }
      ],
      ['an update that leaves a coherent instance alone', 'mongodb', 'replica_set', 'rs0', { notes: 'x' }],
      ['a Redis replica set', 'redis', 'standalone', null, { topology: 'REPLICA_SET' }],
      ['a master name on a Redis Sentinel setup', 'redis', 'sentinel', null, { replicaSetName: 'mymaster' }],
      ['an SRV host on a MongoDB instance', 'mongodb', 'sharded', null, { srvHost: 's.example.test' }],
      ['a stored SRV host that a MongoDB instance keeps', 'mongodb', 'sharded', null, { notes: 'x' }, 's.example.test'],
      ['a null SRV host on another engine', 'postgres', 'standalone', null, { srvHost: null }],
      [
        'a stored SRV host on another engine cleared in the same call',
        'postgres',
        'standalone',
        null,
        { srvHost: null },
        's.example.test'
      ]
    ] as [string, string, string, string | null, Record<string, unknown>, string?][])(
      'accepts %s',
      async (_label, engine, topology, replicaSetName, input, srvHost) => {
        const { app, response } = await updateWith(current(engine, topology, replicaSetName, srvHost), input)

        expect(response.json()).not.toHaveProperty('errors')
        expect(steps(app)).toContain('update db_instance')
      }
    )

    it.each([
      ['a topology the stored engine does not have', 'redis', 'standalone', null, { topology: 'SHARDED' }],
      [
        'a topology the stored engine does not have, on a MongoDB instance',
        'mongodb',
        'standalone',
        null,
        { topology: 'CLUSTER' }
      ],
      [
        'a replica set name on a MongoDB instance that is not a replica set',
        'mongodb',
        'standalone',
        null,
        { replicaSetName: 'rs0' }
      ],
      ['a replica set name on another engine', 'postgres', 'replica_set', null, { replicaSetName: 'rs0' }],
      [
        'a move off the replica set that keeps the stored replica set name',
        'mongodb',
        'replica_set',
        'rs0',
        { topology: 'SHARDED' }
      ],
      [
        'a stored replica set name that the new topology cannot keep',
        'mongodb',
        'replica_set',
        'rs0',
        { topology: 'STANDALONE', notes: 'x' }
      ],
      [
        'a Sentinel setup that becomes a Redis replica set and keeps its master name',
        'redis',
        'sentinel',
        'mymaster',
        { topology: 'REPLICA_SET' }
      ],
      ['an SRV host on another engine', 'redis', 'standalone', null, { srvHost: 's.example.test' }],
      ['a stored SRV host on another engine that the call leaves', 'mysql', 'standalone', null, { notes: 'x' }, 's.example.test']
    ] as [string, string, string, string | null, Record<string, unknown>, string?][])(
      'refuses %s',
      async (_label, engine, topology, replicaSetName, input, srvHost) => {
        const { app, response } = await updateWith(current(engine, topology, replicaSetName, srvHost), input)

        expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
        expect(steps(app)).toEqual(['select db_instance'])
        expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
      }
    )
  })

  describe('a standalone instance has one node, as it would be after the update', () => {
    /** An instance of `topology` with `stored` nodes, and what a new node list needs. */
    const holding = (engine: string, topology: string, stored: number) =>
      answering(
        [CURRENT, [{ engine, topology, replica_set_name: null, srv_host: null }]],
        [COUNT_NODES, [{ total: String(stored) }]],
        [SERVERS, [serverRow()]],
        [INSERT_NODES, [{ id: SECOND, position: 0 }]],
        [INSTANCE, [instanceRow()]]
      )

    async function updateWith(row: ReturnType<typeof holding>, input: Record<string, unknown>) {
      const app = await start({ db: { rows: row } })

      return { app, response: await app.post({ query: UPDATE, variables: { id: ID, input } }) }
    }

    it('counts the stored nodes after the row lock and before anything is written, when the call keeps them', async () => {
      const { app, response } = await updateWith(holding('postgres', 'cluster', 1), { topology: 'STANDALONE' })

      expect(response.json()).not.toHaveProperty('errors')
      expect(app.fakeDb.queries[1]).toEqual({
        sql: 'select count(*) as "total" from "qpanel"."db_instance_node" where "id_db_instance" = $1',
        parameters: [ID]
      })
      expect(steps(app).slice(0, 3)).toEqual(['select db_instance', 'select db_instance_node', 'update db_instance'])
      expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
    })

    it.each(['mongodb', 'redis', 'postgres', 'mysql'])(
      'refuses a move of a %s instance to standalone that keeps two nodes, and rolls back',
      async (engine) => {
        const { app, response } = await updateWith(holding(engine, 'cluster', 2), { topology: 'STANDALONE' })

        expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
        expect(steps(app)).toEqual(['select db_instance', 'select db_instance_node'])
        expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
      }
    )

    it.each([
      ['an update of a stored instance with two nodes that touches neither topology nor nodes', 2],
      ['an update of a stored instance with no node that touches neither topology nor nodes', 0]
    ])('refuses %s', async (_label, stored) => {
      const { app, response } = await updateWith(holding('postgres', 'standalone', stored), { notes: 'x' })

      expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
      expect(steps(app)).toEqual(['select db_instance', 'select db_instance_node'])
    })

    it.each([
      ['two nodes given to a standalone instance', 'standalone', { nodes: [NODE, NODE] }],
      ['two nodes given in the call that moves to standalone', 'cluster', { topology: 'STANDALONE', nodes: [NODE, NODE] }]
    ])('refuses %s, without counting the stored ones', async (_label, topology, input) => {
      const { app, response } = await updateWith(holding('postgres', topology, 1), input)

      expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
      expect(steps(app)).toEqual(['select db_instance'])
      expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
    })

    it.each([
      ['one node in place of the two stored', 'standalone', { nodes: [NODE] }],
      ['one node in the call that moves to standalone', 'cluster', { topology: 'STANDALONE', nodes: [NODE] }],
      ['another topology for a stored standalone instance with two nodes', 'standalone', { topology: 'CLUSTER' }],
      ['two nodes in the call that moves off standalone', 'standalone', { topology: 'CLUSTER', nodes: [NODE, NODE] }]
    ])('accepts %s, without counting the stored ones', async (_label, topology, input) => {
      const { app, response } = await updateWith(holding('postgres', topology, 2), input)

      expect(response.json()).not.toHaveProperty('errors')
      expect(steps(app)).toContain('update db_instance')
      expect(app.fakeDb.queries.filter(({ sql }) => COUNT_NODES.test(sql))).toEqual([])
    })
  })

  it.each([
    ['23505', 'CONFLICT'],
    ['23514', 'BAD_USER_INPUT']
  ])('answers a driver error with SQLSTATE %s as %s, rolls back and reports nothing', async (code, expected) => {
    const app = await start({
      db: {
        rows: WORKING,
        failsOn: /^update "qpanel"."db_instance" /u,
        failure: Object.assign(new Error('duplicate key value violates "db_instance_name_unique"'), { code })
      }
    })
    const response = await app.post({ query: UPDATE, variables: { id: ID, input: { name: 'taken' } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: expected } }] })
    expect(response.text).not.toContain('db_instance_name_unique')
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
    expect(app.reported).toEqual([])
  })
})

describe('deleteDbInstance over a fake PostgreSQL', () => {
  it('deletes by id and answers true; the nodes and the accounts go by cascade', async () => {
    const app = await start({ db: { rows: () => [{ id: ID }] } })
    const response = await app.post({ query: `mutation { deleteDbInstance(id: "${ID}") }` })

    expect(response.json()).toEqual({ data: { deleteDbInstance: true } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'delete from "qpanel"."db_instance" where "id" = $1 returning "id"', parameters: [ID] }
    ])
  })

  it('answers NOT_FOUND for a missing instance and for text that is no id', async () => {
    const app = await start()

    expect((await app.post({ query: `mutation { deleteDbInstance(id: "${ID}") }` })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect((await app.post({ query: 'mutation { deleteDbInstance(id: "nope") }' })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toHaveLength(1)
  })

  it('answers CONFLICT when an application database still uses the instance, and reports nothing', async () => {
    const app = await start({
      db: { failsOn: /./u, failure: Object.assign(new Error('violates foreign key "id_db_instance"'), { code: '23001' }) }
    })
    const response = await app.post({ query: `mutation { deleteDbInstance(id: "${ID}") }` })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'CONFLICT' } }] })
    expect(response.text).not.toContain('id_db_instance')
    expect(app.reported).toEqual([])
  })
})
