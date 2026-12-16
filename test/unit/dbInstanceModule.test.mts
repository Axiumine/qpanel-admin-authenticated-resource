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

function nodeRow(id: string, idDbInstance: string, host: string, position: number): Record<string, unknown> {
  return {
    id,
    id_db_instance: idDbInstance,
    id_datacenter: DC,
    datacenter_name: 'Hetzner FSN1',
    host,
    port: 27017,
    node_role: 'primary',
    position,
    created_at: CREATED,
    updated_at: UPDATED
  }
}

/** What the fake PostgreSQL answers: the first entry whose pattern the statement matches, no rows when none does. */
function answering(...entries: [RegExp, Record<string, unknown>[]][]): (sql: string) => Record<string, unknown>[] {
  return (sql) => entries.find(([pattern]) => pattern.test(sql))?.[1] ?? []
}

const DATACENTERS = /^select "id" from "qpanel"."datacenter" where "id" in /u
const CURRENT =
  /^select "engine", "topology", "replica_set_name", "srv_host" from "qpanel"."db_instance" where "id" = \$1 for update$/u
const INSERT_INSTANCE = /^insert into "qpanel"."db_instance" /u
const INSTANCE = /^select \* from "qpanel"."db_instance" where "id" = \$1$/u
const NODES = /^select "qpanel"."db_instance_node".\*, /u

const NODES_SQL =
  'select "qpanel"."db_instance_node".*, "qpanel"."datacenter"."name" as "datacenter_name" from "qpanel"."db_instance_node" inner join "qpanel"."datacenter" on "qpanel"."datacenter"."id" = "qpanel"."db_instance_node"."id_datacenter" where "qpanel"."db_instance_node"."id_db_instance" in ($1) order by "qpanel"."db_instance_node"."position", "qpanel"."db_instance_node"."id"'

/** `select db_instance`, `insert db_instance_node`: the verb and the table of every statement, to compare the order of what was sent. */
function steps(app: TestApp): string[] {
  return app.fakeDb.statements.map((sql) => {
    const table = /(?:from|into|update) "qpanel"\."(\w+)"/u.exec(sql)?.[1]

    return `${sql.split(' ')[0]} ${table}`
  })
}

const FIELDS = `id engine name version topology replicaSetName environments tls srvHost params notes createdAt updatedAt
  nodes { id idDatacenter datacenterName host port nodeRole position }`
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
      host: 'a.example.test',
      port: 27017,
      nodeRole: 'primary',
      position: 0
    }
  ]
}
const CREATE = `mutation ($input: DbInstanceInput!) { createDbInstance(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: DbInstanceUpdateInput!) { updateDbInstance(id: $id, input: $input) { ${FIELDS} } }`

const NODE = { idDatacenter: DC, host: 'A.example.test', port: 27_017 }
const MONGO = { engine: 'MONGODB', name: 'mongo-main', topology: 'REPLICA_SET', environments: ['PRODUCTION'], nodes: [NODE] }

/** What the statements of a create or an update that finds everything answer. */
const WORKING = answering(
  [DATACENTERS, [{ id: DC }]],
  [CURRENT, [{ engine: 'mongodb', topology: 'replica_set', replica_set_name: 'rs0', srv_host: null }]],
  [INSERT_INSTANCE, [{ id: ID }]],
  [INSTANCE, [instanceRow()]],
  [NODES, [nodeRow(SECOND, ID, 'a.example.test', 0)]],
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
    `mutation { createDbInstance(input: { engine: POSTGRES, name: "x", topology: STANDALONE, environments: [TESTING], nodes: [{ idDatacenter: "${DC}", host: "db1", port: 5432 }] }) { id } }`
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
  it('lists a page with the nodes of every instance in it, read in one statement, and the total', async () => {
    const app = await start({
      db: {
        rows: answering(
          [/count\(/u, [{ total: '7' }]],
          [
            NODES,
            [
              nodeRow('n2', SECOND, 'b2', 0),
              nodeRow('n1', ID, 'b1', 1),
              nodeRow('n0', ID, 'b0', 0),
              nodeRow('n3', SECOND, 'b3', 1)
            ]
          ],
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

  it('searches the name, the version, the replica set name, the SRV host and the host of any node, escaped, as parameters', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '0' }] : []) } })

    await app.post({ query: '{ dbInstances(search: "  100%_x\\\\ ") { total } }' })

    const pattern = '%100\\%\\_x\\\\%'
    const [items, count] = [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))
    const where =
      ' where ("qpanel"."db_instance"."name" ilike $1 or "qpanel"."db_instance"."version" ilike $2 or "qpanel"."db_instance"."replica_set_name" ilike $3 or "qpanel"."db_instance"."srv_host" ilike $4 or exists (select "qpanel"."db_instance_node"."id" from "qpanel"."db_instance_node" where "qpanel"."db_instance_node"."id_db_instance" = "qpanel"."db_instance"."id" and "qpanel"."db_instance_node"."host" ilike $5))'

    expect(items).toEqual({
      sql: `select * from "qpanel"."db_instance"${where} order by lower("name") asc nulls last, "id" asc limit $6 offset $7`,
      parameters: [pattern, pattern, pattern, pattern, pattern, 25, 0]
    })
    expect(count).toEqual({
      sql: `select count(*) as "total" from "qpanel"."db_instance"${where}`,
      parameters: [pattern, pattern, pattern, pattern, pattern]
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
    ['null filters', '{ dbInstances(engine: null, environment: null, idDatacenter: null) { total } }', 'db_instance" order', []]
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
  it('answers the instance with its nodes: two statements, the nodes joined to their datacenter and ordered by position', async () => {
    const app = await start({ db: { rows: WORKING } })
    const response = await app.post({ query: `{ dbInstance(id: "${ID}") { ${FIELDS} } }` })

    expect(response.json()).toEqual({ data: { dbInstance: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'select * from "qpanel"."db_instance" where "id" = $1', parameters: [ID] },
      { sql: NODES_SQL, parameters: [ID] }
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

describe('createDbInstance over a fake PostgreSQL', () => {
  it('checks the datacenters, inserts the instance and then its nodes, all in one transaction, and answers the stored instance', async () => {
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
            { idDatacenter: DC, host: 'b.example.test', port: 27_018 }
          ]
        }
      }
    })

    expect(response.json()).toEqual({ data: { createDbInstance: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'select "id" from "qpanel"."datacenter" where "id" in ($1)', parameters: [DC] },
      {
        sql: 'insert into "qpanel"."db_instance" ("topology", "replica_set_name", "tls", "params", "engine", "name", "environments") values ($1, $2, $3, $4, $5, $6, $7) returning "id"',
        parameters: ['replica_set', 'rs0', true, '{"authSource":"admin"}', 'mongodb', 'mongo-main', ['production']]
      },
      {
        sql: 'insert into "qpanel"."db_instance_node" ("id_datacenter", "host", "port", "node_role", "id_db_instance", "position") values ($1, $2, $3, $4, $5, $6), ($7, $8, $9, $10, $11, $12)',
        parameters: [DC, 'a.example.test', 27_017, 'primary', ID, 0, DC, 'b.example.test', 27_018, null, ID, 1]
      },
      { sql: 'select * from "qpanel"."db_instance" where "id" = $1', parameters: [ID] },
      { sql: NODES_SQL, parameters: [ID] }
    ])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('asks for each datacenter once, however many nodes are in it', async () => {
    const app = await start({
      db: { rows: answering([DATACENTERS, [{ id: DC }, { id: DC2 }]], [INSERT_INSTANCE, [{ id: ID }]]) }
    })

    await app.post({
      query: CREATE,
      variables: {
        input: {
          ...MONGO,
          nodes: [NODE, { ...NODE, host: 'b' }, { ...NODE, idDatacenter: DC2, host: 'c' }, { ...NODE, host: 'd' }]
        }
      }
    })

    expect(app.fakeDb.queries[0]).toEqual({
      sql: 'select "id" from "qpanel"."datacenter" where "id" in ($1, $2)',
      parameters: [DC, DC2]
    })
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

  it('refuses a datacenter that does not exist with BAD_USER_INPUT, inserts nothing and rolls back', async () => {
    const app = await start({ db: { rows: answering([DATACENTERS, []]) } })
    const response = await app.post({ query: CREATE, variables: { input: MONGO } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(steps(app)).toEqual(['select datacenter'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
  })

  it('refuses a node list that names one datacenter that is there and one that is not', async () => {
    const app = await start({ db: { rows: answering([DATACENTERS, [{ id: DC }]]) } })
    const response = await app.post({
      query: CREATE,
      variables: { input: { ...MONGO, nodes: [NODE, { ...NODE, idDatacenter: DC2 }] } }
    })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(steps(app)).toEqual(['select datacenter'])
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
      ['a node with a bad port', { nodes: [{ ...NODE, port: 0 }] }],
      ['a node with a bad datacenter id', { nodes: [{ ...NODE, idDatacenter: 'nope' }] }],
      ['a node with a URL for a host', { nodes: [{ ...NODE, host: 'https://db1' }] }],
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
      query: `mutation { createDbInstance(input: { engine: POSTGRES, name: "pg", topology: STANDALONE, environments: [PRODUCTION, TESTING], params: { sslmode: "require", pool: 5, on: true }, nodes: [{ idDatacenter: "${DC}", host: "db1", port: 5432 }] }) { id } }`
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
      { sql: NODES_SQL, parameters: [ID] }
    ])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('touches updated_at for an input that names nothing, and leaves the nodes alone', async () => {
    const app = await start({ db: { rows: WORKING } })

    await app.post({ query: UPDATE, variables: { id: ID, input: {} } })

    expect(steps(app)).toEqual(['select db_instance', 'update db_instance', 'select db_instance', 'select db_instance_node'])
    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'update "qpanel"."db_instance" set "updated_at" = now() where "id" = $1',
      parameters: [ID]
    })
  })

  it('replaces the node list when it is named: the datacenters are checked, the old nodes deleted, the new ones written by position', async () => {
    const app = await start({ db: { rows: WORKING } })

    await app.post({
      query: UPDATE,
      variables: {
        id: ID,
        input: {
          nodes: [
            { ...NODE, nodeRole: 'primary' },
            { idDatacenter: DC, host: 'B.example.test', port: 27_018 }
          ]
        }
      }
    })

    expect(app.fakeDb.queries.slice(0, 5)).toEqual([
      {
        sql: 'select "engine", "topology", "replica_set_name", "srv_host" from "qpanel"."db_instance" where "id" = $1 for update',
        parameters: [ID]
      },
      { sql: 'select "id" from "qpanel"."datacenter" where "id" in ($1)', parameters: [DC] },
      { sql: 'delete from "qpanel"."db_instance_node" where "id_db_instance" = $1', parameters: [ID] },
      {
        sql: 'insert into "qpanel"."db_instance_node" ("id_datacenter", "host", "port", "node_role", "id_db_instance", "position") values ($1, $2, $3, $4, $5, $6), ($7, $8, $9, $10, $11, $12)',
        parameters: [DC, 'a.example.test', 27_017, 'primary', ID, 0, DC, 'b.example.test', 27_018, null, ID, 1]
      },
      { sql: 'update "qpanel"."db_instance" set "updated_at" = now() where "id" = $1', parameters: [ID] }
    ])
  })

  it('refuses a datacenter that does not exist, keeps the old nodes and rolls back', async () => {
    const app = await start({
      db: {
        rows: answering([CURRENT, [{ engine: 'mongodb', topology: 'replica_set', replica_set_name: null, srv_host: null }]])
      }
    })
    const response = await app.post({ query: UPDATE, variables: { id: ID, input: { nodes: [NODE] } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(steps(app)).toEqual(['select db_instance', 'select datacenter'])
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
      ['a bad host', { nodes: [{ ...NODE, host: 'a b' }] }],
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
