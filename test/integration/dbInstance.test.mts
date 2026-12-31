import { setTimeout as sleep } from 'node:timers/promises'

import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The database instance operations against the real thing: PostgreSQL as `qpanel_test_app` (the real SQL, the enums, the `jsonb`
 * column, the unique name, the cascade to the nodes, the restrict of an application database, the transactions that make a node
 * replacement all-or-nothing) and the Redis cluster as `qpanel_dev` (the session). Every instance and datacenter carries this file's
 * run prefix in its name, a test reads only what carries it and deletes what it made. Never the `admin` row.
 */
const PREFIX = newRunPrefix()

let service: LiveService
let db: Kysely<Database>
let authorization: string
let datacenters: { home: string; cloud: string }
/** One server with no address of its own in each datacenter, so that a node on it listens on what is written for it. */
let servers: { home: string; cloud: string }

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService()
  authorization = (await service.login()).authorization
  await clean()

  const inserted = await db
    .insertInto('datacenter')
    .values(['home', 'cloud'].map((name) => ({ name: `${PREFIX}${name}`, region: 'rack 1' })))
    .returning(['id', 'name'])
    .execute()

  datacenters = {
    home: inserted.find((row) => row.name === `${PREFIX}home`)?.id as string,
    cloud: inserted.find((row) => row.name === `${PREFIX}cloud`)?.id as string
  }
  servers = { home: await server('home', 'home-db'), cloud: await server('cloud', 'cloud-db') }
})

async function server(datacenter: 'home' | 'cloud', name: string, addresses: { privateIpv4?: string[] } = {}): Promise<string> {
  const row = await db
    .insertInto('server')
    .values({ idDatacenter: datacenters[datacenter], name: `${PREFIX}${name}`, ...addresses })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

afterAll(async () => {
  await clean()
  await service.stop()
  await db.destroy()
})

afterEach(async () => {
  await db.deleteFrom('appDatabase').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('dbInstance').where('name', 'like', `${PREFIX}%`).execute()
})

/** Deletes what this file made: the application databases and the instances (their nodes go with them), then the servers, the datacenters they restrict and the provider of those. */
async function clean() {
  await db.deleteFrom('appDatabase').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('dbInstance').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('server').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('datacenter').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('datacenterProvider').where('name', 'like', `${PREFIX}%`).execute()
}

const FIELDS = `id engine name version topology replicaSetName environments tls srvHost params notes createdAt updatedAt
  nodes { id idDatacenter datacenterName host port nodeRole }`
const CREATE = `mutation ($input: DbInstanceInput!) { createDbInstance(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: DbInstanceUpdateInput!) { updateDbInstance(id: $id, input: $input) { ${FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteDbInstance(id: $id) }'
const GET = `query ($id: ID!) { dbInstance(id: $id) { ${FIELDS} } }`
const LIST = `query ($search: String, $sort: [DbInstanceSort!], $limit: Int, $offset: Int, $engine: DbEngine, $environment: Environment, $idDatacenter: ID, $idDatacenterProvider: ID) {
  dbInstances(search: $search, sort: $sort, limit: $limit, offset: $offset, engine: $engine, environment: $environment, idDatacenter: $idDatacenter, idDatacenterProvider: $idDatacenterProvider) {
    total items { id name engine nodes { host } }
  }
}`

const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'

function node(idServer: string, host: string, port = 27_017, nodeRole?: string) {
  return { idServer, addresses: [{ host, port }], ...(nodeRole === undefined ? {} : { nodeRole }) }
}

async function create(name: string, input: Record<string, unknown> = {}): Promise<{ id: string }> {
  const answer = await gql(service, authorization, CREATE, {
    input: {
      engine: 'POSTGRES',
      name: `${PREFIX}${name}`,
      topology: 'STANDALONE',
      environments: ['TESTING'],
      nodes: [node(servers.home, `${name}.example.test`, 5432)],
      ...input
    }
  })

  expect(answer.errors).toBeUndefined()

  return answer.data?.['createDbInstance'] as { id: string }
}

/** Inserts instances straight into the table (a list test needs many, and the dates it chooses). Answers their ids by name. */
async function seed(
  rows: {
    name: string
    engine?: 'mongodb' | 'redis' | 'postgres' | 'mysql'
    topology?: 'standalone' | 'replica_set' | 'sharded' | 'cluster' | 'sentinel'
    environments?: ('development' | 'testing' | 'staging' | 'production')[]
    version?: string
    srvHost?: string
    replicaSetName?: string
    createdAt?: Date
    updatedAt?: Date
    hosts?: string[]
    datacenter?: string
  }[]
) {
  const ids = new Map<string, string>()

  for (const { hosts, datacenter, ...row } of rows) {
    const inserted = await db
      .insertInto('dbInstance')
      .values({ engine: 'postgres', topology: 'standalone', environments: ['testing'], ...row, name: `${PREFIX}${row.name}` })
      .returning('id')
      .executeTakeFirstOrThrow()

    // `hosts: []` leaves the instance with no node
    for (const [position, host] of (hosts ?? [`${row.name}.example.test`]).entries()) {
      const added = await db
        .insertInto('dbInstanceNode')
        .values({ idDbInstance: inserted.id, idDatacenter: datacenter ?? datacenters.home, position })
        .returning('id')
        .executeTakeFirstOrThrow()

      await db
        .insertInto('dbInstanceNodeAddress')
        .values({ idDbInstanceNode: added.id, position: 0, host, port: 5432 })
        .execute()
    }
    ids.set(row.name, inserted.id)
  }

  return ids
}

async function names(variables: Record<string, unknown>): Promise<{ names: string[]; total: unknown }> {
  const answer = await gql(service, authorization, LIST, { search: PREFIX, ...variables })
  const page = answer.data?.['dbInstances'] as { total: number; items: { name: string }[] }

  return { names: page.items.map((item) => item.name.slice(PREFIX.length)), total: page.total }
}

async function nodeRows(idDbInstance: string) {
  return await db
    .selectFrom('dbInstanceNode')
    .innerJoin('dbInstanceNodeAddress', 'dbInstanceNodeAddress.idDbInstanceNode', 'dbInstanceNode.id')
    .select(['dbInstanceNode.id', 'idDatacenter', 'host', 'port', 'nodeRole', 'dbInstanceNode.position'])
    .where('idDbInstance', '=', idDbInstance)
    .orderBy('dbInstanceNode.position')
    .execute()
}

describe('createDbInstance, dbInstance', () => {
  it('creates an instance with its nodes, answers it, stores the enums as the database spells them and the params as an object', async () => {
    const created = await gql(service, authorization, CREATE, {
      input: {
        engine: 'MONGODB',
        name: `  ${PREFIX}mongo  `,
        version: ' 8.0 ',
        topology: 'REPLICA_SET',
        replicaSetName: ' rs0 ',
        environments: ['PRODUCTION', 'DEVELOPMENT'],
        tls: true,
        srvHost: ' Cluster0.Example.Test ',
        params: { authSource: 'admin', retryWrites: true, maxPoolSize: 20, ratio: 1.5 },
        notes: ' the main one ',
        nodes: [
          node(servers.home, ' Mongo1.Example.Test ', 27_017, ' primary '),
          node(servers.cloud, '10.0.0.6'),
          node(servers.home, 'mongo3.example.test', 27_019, 'secondary')
        ]
      }
    })
    const instance = created.data?.['createDbInstance'] as Record<string, unknown>
    const row = await db
      .selectFrom('dbInstance')
      .selectAll()
      .where('id', '=', instance['id'] as string)
      .executeTakeFirstOrThrow()
    const nodes = await nodeRows(row.id)

    expect(created.errors).toBeUndefined()
    expect(row).toMatchObject({
      engine: 'mongodb',
      name: `${PREFIX}mongo`,
      version: '8.0',
      topology: 'replica_set',
      replicaSetName: 'rs0',
      environments: ['development', 'production'],
      tls: true,
      srvHost: 'cluster0.example.test',
      params: { authSource: 'admin', retryWrites: true, maxPoolSize: 20, ratio: 1.5 },
      notes: 'the main one'
    })
    expect(nodes.map((n) => [n.host, n.port, n.nodeRole, n.position, n.idDatacenter])).toEqual([
      ['mongo1.example.test', 27_017, 'primary', 0, datacenters.home],
      ['10.0.0.6', 27_017, null, 1, datacenters.cloud],
      ['mongo3.example.test', 27_019, 'secondary', 2, datacenters.home]
    ])
    expect(instance).toEqual({
      id: row.id,
      engine: 'MONGODB',
      name: `${PREFIX}mongo`,
      version: '8.0',
      topology: 'REPLICA_SET',
      replicaSetName: 'rs0',
      environments: ['DEVELOPMENT', 'PRODUCTION'],
      tls: true,
      srvHost: 'cluster0.example.test',
      params: { authSource: 'admin', retryWrites: true, maxPoolSize: 20, ratio: 1.5 },
      notes: 'the main one',
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      nodes: [
        {
          id: nodes[0]?.id,
          idDatacenter: datacenters.home,
          datacenterName: `${PREFIX}home`,
          host: 'mongo1.example.test',
          port: 27_017,
          nodeRole: 'primary'
        },
        {
          id: nodes[1]?.id,
          idDatacenter: datacenters.cloud,
          datacenterName: `${PREFIX}cloud`,
          host: '10.0.0.6',
          port: 27_017,
          nodeRole: null
        },
        {
          id: nodes[2]?.id,
          idDatacenter: datacenters.home,
          datacenterName: `${PREFIX}home`,
          host: 'mongo3.example.test',
          port: 27_019,
          nodeRole: 'secondary'
        }
      ]
    })
    expect(await gql(service, authorization, GET, { id: row.id })).toEqual({ data: { dbInstance: instance } })
  })

  it('creates an instance with the columns that have a default left out, which take it', async () => {
    const answer = await gql(service, authorization, CREATE, {
      input: {
        engine: 'REDIS',
        name: `${PREFIX}redis`,
        topology: 'SENTINEL',
        environments: ['STAGING'],
        version: '  ',
        srvHost: null,
        notes: '',
        nodes: [node(servers.home, 'redis1.example.test', 6379)]
      }
    })

    expect(answer.data?.['createDbInstance']).toMatchObject({
      engine: 'REDIS',
      topology: 'SENTINEL',
      version: null,
      replicaSetName: null,
      environments: ['STAGING'],
      tls: false,
      srvHost: null,
      params: {},
      notes: null
    })
  })

  it('takes params as a literal in the document too', async () => {
    const answer = await gql(
      service,
      authorization,
      `mutation { createDbInstance(input: { engine: POSTGRES, name: "${PREFIX}literal", topology: STANDALONE, environments: [TESTING], params: { sslmode: "require", pool: 5, on: true }, nodes: [{ idServer: "${servers.home}", addresses: [{ host: "db1", port: 5432 }] }] }) { params } }`
    )

    expect(answer.data?.['createDbInstance']).toEqual({ params: { sslmode: 'require', pool: 5, on: true } })
  })

  it('accepts every topology of every engine, and refuses the others, storing nothing', async () => {
    const allowed = {
      MONGODB: ['STANDALONE', 'REPLICA_SET', 'SHARDED'],
      REDIS: ['STANDALONE', 'REPLICA_SET', 'CLUSTER', 'SENTINEL'],
      POSTGRES: ['STANDALONE', 'REPLICA_SET', 'CLUSTER'],
      MYSQL: ['STANDALONE', 'REPLICA_SET', 'CLUSTER'],
      NEO4J: ['STANDALONE', 'CLUSTER'],
      QDRANT: ['STANDALONE', 'CLUSTER']
    }
    let counter = 0

    for (const engine of Object.keys(allowed) as (keyof typeof allowed)[]) {
      for (const topology of ['STANDALONE', 'REPLICA_SET', 'SHARDED', 'CLUSTER', 'SENTINEL']) {
        counter += 1

        const answer = await gql(service, authorization, CREATE, {
          input: {
            engine,
            name: `${PREFIX}t${counter}`,
            topology,
            environments: ['TESTING'],
            nodes: [node(servers.home, 'db1', 5432)]
          }
        })

        if (allowed[engine].includes(topology)) expect(answer.errors, `${engine} ${topology}`).toBeUndefined()
        else expect(codesOf(answer), `${engine} ${topology}`).toEqual(['BAD_USER_INPUT'])
      }
    }

    expect((await names({})).total).toBe(17)
  })

  it('refuses a standalone instance with two nodes for every engine, and stores nothing', async () => {
    for (const engine of ['MONGODB', 'REDIS', 'POSTGRES', 'MYSQL', 'NEO4J', 'QDRANT']) {
      const answer = await gql(service, authorization, CREATE, {
        input: {
          engine,
          name: `${PREFIX}pair`,
          topology: 'STANDALONE',
          environments: ['TESTING'],
          nodes: [node(servers.home, 'a', 5432), node(servers.cloud, 'b', 5432)]
        }
      })

      expect(codesOf(answer), engine).toEqual(['BAD_USER_INPUT'])
    }

    expect((await names({})).total).toBe(0)
  })

  it('takes a replica set name on a MongoDB replica set or a Redis Sentinel setup and on nothing else', async () => {
    const mongo = { engine: 'MONGODB', topology: 'REPLICA_SET', replicaSetName: 'rs0' }
    const sentinel = { engine: 'REDIS', topology: 'SENTINEL', replicaSetName: 'mymaster' }

    expect((await create('rs-ok', mongo)).id).toBeDefined()
    expect(await create('sentinel-ok', sentinel)).toMatchObject({ topology: 'SENTINEL', replicaSetName: 'mymaster' })
    expect(
      codesOf(
        await gql(service, authorization, CREATE, {
          input: {
            engine: 'REDIS',
            name: `${PREFIX}rs3`,
            topology: 'REPLICA_SET',
            environments: ['TESTING'],
            replicaSetName: 'mymaster',
            nodes: [node(servers.home, 'a')]
          }
        })
      )
    ).toEqual(['BAD_USER_INPUT'])
    expect(
      codesOf(
        await gql(service, authorization, CREATE, {
          input: {
            engine: 'MONGODB',
            name: `${PREFIX}rs1`,
            topology: 'SHARDED',
            environments: ['TESTING'],
            replicaSetName: 'rs0',
            nodes: [node(servers.home, 'a')]
          }
        })
      )
    ).toEqual(['BAD_USER_INPUT'])
    expect(
      codesOf(
        await gql(service, authorization, CREATE, {
          input: {
            engine: 'POSTGRES',
            name: `${PREFIX}rs2`,
            topology: 'REPLICA_SET',
            environments: ['TESTING'],
            replicaSetName: 'rs0',
            nodes: [node(servers.home, 'a')]
          }
        })
      )
    ).toEqual(['BAD_USER_INPUT'])
  })

  it('refuses a name that is taken with CONFLICT, and leaves the first instance and its nodes as they were', async () => {
    const first = await create('taken', { nodes: [node(servers.home, 'first.example.test', 5432)] })
    const answer = await gql(service, authorization, CREATE, {
      input: {
        engine: 'POSTGRES',
        name: `${PREFIX}taken`,
        topology: 'STANDALONE',
        environments: ['TESTING'],
        nodes: [node(servers.cloud, 'second.example.test', 5432)]
      }
    })

    expect(codesOf(answer)).toEqual(['CONFLICT'])
    expect((await nodeRows(first.id)).map((n) => n.host)).toEqual(['first.example.test'])
    expect(
      await db.selectFrom('dbInstanceNodeAddress').select('id').where('host', '=', 'second.example.test').execute()
    ).toEqual([])
    expect(service.reported).toEqual([])
  })

  it('refuses a datacenter that does not exist with BAD_USER_INPUT, and stores nothing', async () => {
    const answer = await gql(service, authorization, CREATE, {
      input: {
        engine: 'POSTGRES',
        name: `${PREFIX}ghost`,
        topology: 'CLUSTER',
        environments: ['TESTING'],
        nodes: [node(servers.home, 'a', 5432), node(MISSING, 'b', 5432)]
      }
    })

    expect(codesOf(answer)).toEqual(['BAD_USER_INPUT'])
    expect((await names({})).total).toBe(0)
  })

  it('refuses what the rules refuse with BAD_USER_INPUT, and stores nothing', async () => {
    const base = {
      engine: 'POSTGRES',
      name: `${PREFIX}bad`,
      topology: 'STANDALONE',
      environments: ['TESTING'],
      nodes: [node(servers.home, 'a', 5432)]
    }
    const attempts: Record<string, unknown>[] = [
      { name: '   ' },
      { environments: [] },
      { environments: ['TESTING', 'TESTING'] },
      { environments: null },
      { environments: ['QA'] },
      { name: `${PREFIX}${'x'.repeat(100)}` },
      { nodes: [] },
      { nodes: [node(servers.home, 'a', 0)] },
      { nodes: [node(servers.home, 'a', 65_536)] },
      { nodes: [node(servers.home, 'https://a', 5432)] },
      { nodes: [node(servers.home, 'a:5432', 5432)] },
      { nodes: [node('not-a-uuid', 'a', 5432)] },
      { params: { nested: { a: 1 } } },
      { params: [1] },
      { params: { 'bad key': 1 } },
      { params: { a: '\u0000' } },
      { params: { a: 'x'.repeat(5000) } },
      { tls: null },
      { engine: 'MONGODB', srvHost: 'mongodb+srv://x' },
      { srvHost: 's.example.test' },
      { engine: 'MYSQL', srvHost: 's.example.test' },
      { engine: 'REDIS', srvHost: 's.example.test' }
    ]

    for (const change of attempts) {
      expect(
        codesOf(await gql(service, authorization, CREATE, { input: { ...base, ...change } })),
        JSON.stringify(Object.keys(change))
      ).toEqual(['BAD_USER_INPUT'])
    }

    expect((await names({})).total).toBe(0)
  })

  it('answers NOT_FOUND for an id that names no instance and for text that is no id', async () => {
    for (const id of [MISSING, 'not-an-id'])
      expect(codesOf(await gql(service, authorization, GET, { id }))).toEqual(['NOT_FOUND'])
  })
})

describe('the server of a node', () => {
  const NODES = `query ($id: ID!) { dbInstance(id: $id) {
    nodes { idDatacenter idServer serverName addresses { host port customHost customPort } host port } } }`

  it("fills the defaults from the server's address and the engine's port, keeps what is written, and follows the server", async () => {
    const idServer = await server('cloud', 'addressed', { privateIpv4: ['10.1.0.7', '10.1.0.8'] })
    const { id } = await create('listens', {
      topology: 'CLUSTER',
      nodes: [{ idServer, addresses: [{}, { port: 6000 }, { host: 'Public.Example.Test' }] }, { idServer }]
    })
    const read = async () => (await gql(service, authorization, NODES, { id })).data?.['dbInstance']
    const listens = (host: string, port: number, customHost: string | null = null, customPort: number | null = null) => ({
      host,
      port,
      customHost,
      customPort
    })
    const onServer = {
      idDatacenter: datacenters.cloud,
      idServer,
      serverName: `${PREFIX}addressed`,
      host: '10.1.0.7',
      port: 5432
    }

    expect(await read()).toEqual({
      nodes: [
        {
          ...onServer,
          addresses: [
            listens('10.1.0.7', 5432),
            listens('10.1.0.7', 6000, null, 6000),
            listens('public.example.test', 5432, 'public.example.test')
          ]
        },
        { ...onServer, addresses: [listens('10.1.0.7', 5432)] }
      ]
    })

    await db
      .updateTable('server')
      .set({ privateIpv4: ['10.1.0.9'] })
      .where('id', '=', idServer)
      .execute()

    expect(await read()).toMatchObject({ nodes: [{ host: '10.1.0.9' }, { host: '10.1.0.9' }] })
    expect((await names({ search: '10.1.0.9' })).names).toEqual(['listens'])
    expect((await names({ search: `${PREFIX}ADDRESSED` })).names).toEqual(['listens'])
  })

  it('refuses a server that has no address for a node that names no host, and one that is not there', async () => {
    for (const nodes of [[{ idServer: servers.home }], [{ idServer: MISSING, addresses: [{ host: 'a' }] }]]) {
      const answer = await gql(service, authorization, CREATE, {
        input: { engine: 'POSTGRES', name: `${PREFIX}bare`, topology: 'STANDALONE', environments: ['TESTING'], nodes }
      })

      expect(codesOf(answer)).toEqual(['BAD_USER_INPUT'])
    }
  })

  it('keeps a server that a node runs on from being deleted', async () => {
    const idServer = await server('home', 'busy', { privateIpv4: ['10.2.0.1'] })
    const { id } = await create('busy', { nodes: [{ idServer }] })
    const remove = 'mutation ($id: ID!) { deleteServer(id: $id) }'

    expect(codesOf(await gql(service, authorization, remove, { id: idServer }))).toEqual(['CONFLICT'])

    await gql(service, authorization, DELETE, { id })

    expect(await gql(service, authorization, remove, { id: idServer })).toEqual({ data: { deleteServer: true } })
  })
})

describe('updateDbInstance', () => {
  it('updates only what the input names, moves updatedAt and keeps the nodes', async () => {
    const created = (
      await gql(service, authorization, CREATE, {
        input: {
          engine: 'POSTGRES',
          name: `${PREFIX}pg`,
          topology: 'STANDALONE',
          environments: ['TESTING'],
          version: '17',
          tls: true,
          params: { sslmode: 'require' },
          notes: 'n',
          nodes: [node(servers.home, 'pg1.example.test', 5432, 'primary')]
        }
      })
    ).data?.['createDbInstance'] as { id: string; updatedAt: string; nodes: { id: string }[] }

    const answer = await gql(service, authorization, UPDATE, {
      id: created.id,
      input: { name: `${PREFIX}pg-main`, environments: ['STAGING'] }
    })
    const after = answer.data?.['updateDbInstance'] as Record<string, unknown>

    expect(after).toMatchObject({
      name: `${PREFIX}pg-main`,
      environments: ['STAGING'],
      version: '17',
      tls: true,
      params: { sslmode: 'require' },
      notes: 'n'
    })
    expect(new Date(after['updatedAt'] as string).getTime()).toBeGreaterThan(new Date(created.updatedAt).getTime())
    expect((after['nodes'] as { id: string }[]).map((n) => n.id)).toEqual(created.nodes.map((n) => n.id))
  })

  it('sets every column: the version, the topology, the TLS flag, the SRV host, the params (replaced, not merged) and the notes', async () => {
    const { id } = await create('every', { engine: 'MONGODB', params: { a: 1, b: 2 } })
    const answer = await gql(service, authorization, UPDATE, {
      id,
      input: {
        version: ' 18 ',
        topology: 'SHARDED',
        tls: true,
        srvHost: 'S.example.test',
        params: { c: 3 },
        notes: ' n ',
        environments: ['PRODUCTION', 'TESTING']
      }
    })

    expect(answer.data?.['updateDbInstance']).toMatchObject({
      version: '18',
      topology: 'SHARDED',
      tls: true,
      srvHost: 's.example.test',
      params: { c: 3 },
      notes: 'n',
      environments: ['TESTING', 'PRODUCTION']
    })
  })

  it('replaces the environments, in the order of the enum, and refuses null, an empty list and a repeat, changing nothing', async () => {
    const { id } = await create('served', { environments: ['PRODUCTION', 'STAGING'] })
    const stored = async () =>
      await db.selectFrom('dbInstance').select(['environments', 'updatedAt']).where('id', '=', id).executeTakeFirstOrThrow()
    const before = await stored()

    expect(before.environments).toEqual(['staging', 'production'])

    for (const environments of [null, [], ['TESTING', 'TESTING']]) {
      const answer = await gql(service, authorization, UPDATE, { id, input: { environments } })

      expect(codesOf(answer), JSON.stringify(environments)).toEqual(['BAD_USER_INPUT'])
    }

    expect(await stored()).toEqual(before)

    const answer = await gql(service, authorization, UPDATE, {
      id,
      input: { environments: ['PRODUCTION', 'STAGING', 'TESTING', 'DEVELOPMENT'] }
    })

    expect(answer.data?.['updateDbInstance']).toMatchObject({
      environments: ['DEVELOPMENT', 'TESTING', 'STAGING', 'PRODUCTION']
    })
    expect((await stored()).environments).toEqual(['development', 'testing', 'staging', 'production'])
  })

  it('clears the version, the SRV host and the notes with null or a blank text, and params with an empty object', async () => {
    const { id } = await create('clear', {
      engine: 'MONGODB',
      version: '1',
      srvHost: 's.example.test',
      notes: 'n',
      params: { a: 1 }
    })

    const nulls = await gql(service, authorization, UPDATE, {
      id,
      input: { version: null, srvHost: null, notes: null, params: {} }
    })

    expect(nulls.data?.['updateDbInstance']).toMatchObject({
      version: null,
      srvHost: null,
      notes: null,
      params: {}
    })

    await gql(service, authorization, UPDATE, { id, input: { version: '1', srvHost: 's.example.test', notes: 'n' } })

    const blanks = await gql(service, authorization, UPDATE, { id, input: { version: ' ', srvHost: ' ', notes: ' ' } })

    expect(blanks.data?.['updateDbInstance']).toMatchObject({ version: null, srvHost: null, notes: null })
  })

  it('accepts an update that names nothing', async () => {
    const created = await create('empty')
    const answer = await gql(service, authorization, UPDATE, { id: created.id, input: {} })

    expect(answer.data?.['updateDbInstance']).toMatchObject({ id: created.id })
  })

  it('replaces the node list when it is named: new rows in the order given, the old ones gone', async () => {
    const created = (
      await gql(service, authorization, CREATE, {
        input: {
          engine: 'POSTGRES',
          name: `${PREFIX}swap`,
          topology: 'CLUSTER',
          environments: ['TESTING'],
          nodes: [node(servers.home, 'old1', 5432), node(servers.home, 'old2', 5432)]
        }
      })
    ).data?.['createDbInstance'] as { id: string; nodes: { id: string }[] }

    const answer = await gql(service, authorization, UPDATE, {
      id: created.id,
      input: { nodes: [node(servers.cloud, 'new1', 5433, 'primary'), node(servers.home, 'new2', 5434)] }
    })
    const nodes = (
      answer.data?.['updateDbInstance'] as {
        nodes: { id: string; host: string; port: number; nodeRole: string | null; datacenterName: string }[]
      }
    ).nodes

    expect(nodes.map((n) => [n.host, n.port, n.nodeRole, n.datacenterName])).toEqual([
      ['new1', 5433, 'primary', `${PREFIX}cloud`],
      ['new2', 5434, null, `${PREFIX}home`]
    ])
    expect((await nodeRows(created.id)).map((n) => [n.host, n.position])).toEqual([
      ['new1', 0],
      ['new2', 1]
    ])
    expect(nodes.some((n) => created.nodes.some((old) => old.id === n.id))).toBe(false)
  })

  it('applies the engine rules to the instance as it would be after the update', async () => {
    const mongo = await create('rs', { engine: 'MONGODB', topology: 'REPLICA_SET', replicaSetName: 'rs0' })
    const redis = await create('plain', { engine: 'REDIS', topology: 'STANDALONE' })

    // a move off the replica set that keeps the stored replica set name
    expect(codesOf(await gql(service, authorization, UPDATE, { id: mongo.id, input: { topology: 'SHARDED' } }))).toEqual([
      'BAD_USER_INPUT'
    ])
    // a topology the stored engine does not have
    expect(codesOf(await gql(service, authorization, UPDATE, { id: redis.id, input: { topology: 'SHARDED' } }))).toEqual([
      'BAD_USER_INPUT'
    ])
    // a replica set name on an instance that is not a MongoDB replica set
    expect(codesOf(await gql(service, authorization, UPDATE, { id: redis.id, input: { replicaSetName: 'rs0' } }))).toEqual([
      'BAD_USER_INPUT'
    ])
    expect(await gql(service, authorization, GET, { id: mongo.id })).toMatchObject({
      data: { dbInstance: { topology: 'REPLICA_SET', replicaSetName: 'rs0' } }
    })

    const moved = await gql(service, authorization, UPDATE, {
      id: mongo.id,
      input: { topology: 'SHARDED', replicaSetName: null }
    })

    expect(moved.data?.['updateDbInstance']).toMatchObject({ topology: 'SHARDED', replicaSetName: null })

    const back = await gql(service, authorization, UPDATE, {
      id: mongo.id,
      input: { topology: 'REPLICA_SET', replicaSetName: 'rs1' }
    })

    expect(back.data?.['updateDbInstance']).toMatchObject({ topology: 'REPLICA_SET', replicaSetName: 'rs1' })
  })

  it('keeps a standalone instance at one node, whether the call changes the topology, the nodes or both', async () => {
    const pair = [node(servers.home, 'a', 5432), node(servers.cloud, 'b', 5432)]
    const cluster = await create('grouped', { topology: 'CLUSTER', nodes: pair })
    const single = await create('single')
    const before = await nodeRows(cluster.id)

    expect(codesOf(await gql(service, authorization, UPDATE, { id: cluster.id, input: { topology: 'STANDALONE' } }))).toEqual([
      'BAD_USER_INPUT'
    ])
    expect(codesOf(await gql(service, authorization, UPDATE, { id: single.id, input: { nodes: pair } }))).toEqual([
      'BAD_USER_INPUT'
    ])
    expect(await nodeRows(cluster.id)).toEqual(before)
    expect(await nodeRows(single.id)).toHaveLength(1)

    const shrunk = await gql(service, authorization, UPDATE, {
      id: cluster.id,
      input: { topology: 'STANDALONE', nodes: [node(servers.home, 'a', 5432)] }
    })
    const grown = await gql(service, authorization, UPDATE, { id: single.id, input: { topology: 'CLUSTER', nodes: pair } })
    const kept = await gql(service, authorization, UPDATE, { id: cluster.id, input: { notes: 'x' } })

    expect(shrunk.errors).toBeUndefined()
    expect(grown.errors).toBeUndefined()
    expect(kept.data?.['updateDbInstance']).toMatchObject({ topology: 'STANDALONE', notes: 'x' })
  })

  it('refuses every update of a standalone instance stored with two nodes, until one leaves it coherent', async () => {
    const ids = await seed([{ name: 'legacy', hosts: ['a', 'b'] }])
    const id = ids.get('legacy') as string

    expect(codesOf(await gql(service, authorization, UPDATE, { id, input: { notes: 'x' } }))).toEqual(['BAD_USER_INPUT'])

    const repaired = await gql(service, authorization, UPDATE, { id, input: { topology: 'CLUSTER', notes: 'x' } })

    expect(repaired.data?.['updateDbInstance']).toMatchObject({ topology: 'CLUSTER', notes: 'x' })
  })

  // The rules judge the instance as it would be after the update. Read without a lock, two updates that run together are each judged
  // against the row as both found it, and each is allowed what the other makes impossible.
  it('judges two updates that arrive together one after the other, never both against the row both found', async () => {
    const mongo = await create('race', { engine: 'MONGODB', topology: 'REPLICA_SET', replicaSetName: 'rs0' })
    const requests: ReturnType<typeof gql>[] = []

    // This transaction holds the instance's row, so both requests arrive before either can act on it. The first is queued before the
    // second, and a row lock is granted in the order it was asked.
    await db.transaction().execute(async (holder) => {
      await holder.selectFrom('dbInstance').select('id').where('id', '=', mongo.id).forUpdate().execute()

      requests.push(gql(service, authorization, UPDATE, { id: mongo.id, input: { topology: 'SHARDED', replicaSetName: null } }))
      await sleep(300)
      requests.push(gql(service, authorization, UPDATE, { id: mongo.id, input: { replicaSetName: 'rs1' } }))
      await sleep(700)
    })

    const [moved, renamed] = await Promise.all(requests)
    const row = await db
      .selectFrom('dbInstance')
      .select(['topology', 'replicaSetName'])
      .where('id', '=', mongo.id)
      .executeTakeFirstOrThrow()

    // The second reads the row the first left: no longer a replica set, so a replica set name is refused, and the row stays coherent.
    expect(moved?.data?.['updateDbInstance']).toMatchObject({ topology: 'SHARDED', replicaSetName: null })
    expect(codesOf(renamed as Awaited<ReturnType<typeof gql>>)).toEqual(['BAD_USER_INPUT'])
    expect(row).toEqual({ topology: 'sharded', replicaSetName: null })
  })

  it('takes an SRV host on MongoDB alone, and one that another engine still has stored must be cleared', async () => {
    const ids = await seed([{ name: 'old-srv', engine: 'redis', srvHost: 's.example.test' }])
    const id = ids.get('old-srv') as string
    const plain = await create('no-srv')

    for (const input of [{ notes: 'x' }, { srvHost: 't.example.test' }]) {
      expect(codesOf(await gql(service, authorization, UPDATE, { id, input })), JSON.stringify(input)).toEqual([
        'BAD_USER_INPUT'
      ])
    }

    expect(codesOf(await gql(service, authorization, UPDATE, { id: plain.id, input: { srvHost: 's.example.test' } }))).toEqual([
      'BAD_USER_INPUT'
    ])
    expect(await gql(service, authorization, GET, { id })).toMatchObject({
      data: { dbInstance: { srvHost: 's.example.test', notes: null } }
    })

    const cleared = await gql(service, authorization, UPDATE, { id, input: { srvHost: null, notes: 'x' } })

    expect(cleared.data?.['updateDbInstance']).toMatchObject({ srvHost: null, notes: 'x' })
  })

  it('is all or nothing: a name that is taken leaves the old nodes and the old columns as they were', async () => {
    await create('holder')

    const target = await create('target', {
      topology: 'CLUSTER',
      notes: 'before',
      nodes: [node(servers.home, 'keep1', 5432), node(servers.home, 'keep2', 5432)]
    })
    const before = await nodeRows(target.id)
    const answer = await gql(service, authorization, UPDATE, {
      id: target.id,
      input: { name: `${PREFIX}holder`, notes: 'after', nodes: [node(servers.cloud, 'lost', 5432)] }
    })

    expect(codesOf(answer)).toEqual(['CONFLICT'])
    expect(await nodeRows(target.id)).toEqual(before)
    expect(await gql(service, authorization, GET, { id: target.id })).toMatchObject({
      data: { dbInstance: { name: `${PREFIX}target`, notes: 'before' } }
    })
    expect(service.reported).toEqual([])
  })

  it('refuses a datacenter that does not exist and keeps the old nodes', async () => {
    const created = await create('keep')
    const before = await nodeRows(created.id)

    expect(
      codesOf(await gql(service, authorization, UPDATE, { id: created.id, input: { nodes: [node(MISSING, 'x', 5432)] } }))
    ).toEqual(['BAD_USER_INPUT'])
    expect(await nodeRows(created.id)).toEqual(before)
  })

  it('refuses what the rules refuse with BAD_USER_INPUT, and changes nothing', async () => {
    const created = await create('rules')
    const attempts: Record<string, unknown>[] = [
      { name: null },
      { name: '  ' },
      { topology: null },
      { tls: null },
      { params: null },
      { nodes: null },
      { nodes: [] },
      { nodes: [node(servers.home, 'a b', 5432)] },
      { params: { a: [1] } }
    ]

    for (const input of attempts) {
      expect(codesOf(await gql(service, authorization, UPDATE, { id: created.id, input })), JSON.stringify(input)).toEqual([
        'BAD_USER_INPUT'
      ])
    }
  })

  it('answers NOT_FOUND for an id that names no instance and for text that is no id', async () => {
    for (const id of [MISSING, 'not-an-id']) {
      expect(codesOf(await gql(service, authorization, UPDATE, { id, input: {} }))).toEqual(['NOT_FOUND'])
      expect(codesOf(await gql(service, authorization, DELETE, { id }))).toEqual(['NOT_FOUND'])
    }
  })
})

describe('deleteDbInstance', () => {
  it('deletes the instance and its nodes, and leaves the datacenters', async () => {
    const created = await create('gone')

    expect(await gql(service, authorization, DELETE, { id: created.id })).toEqual({ data: { deleteDbInstance: true } })
    expect(await db.selectFrom('dbInstance').select('id').where('id', '=', created.id).execute()).toEqual([])
    expect(await nodeRows(created.id)).toEqual([])
    expect(await db.selectFrom('datacenter').select('id').where('id', '=', datacenters.home).execute()).toHaveLength(1)
  })

  it('answers CONFLICT while an application database still uses the instance', async () => {
    const used = await create('used')

    await db
      .insertInto('appDatabase')
      .values({ idDbInstance: used.id, name: `${PREFIX}app` })
      .execute()

    expect(codesOf(await gql(service, authorization, DELETE, { id: used.id }))).toEqual(['CONFLICT'])
    expect(await db.selectFrom('dbInstance').select('id').where('id', '=', used.id).execute()).toHaveLength(1)
    expect(service.reported).toEqual([])
  })
})

describe('dbInstances', () => {
  it('lists by name, ignoring case, in either direction, with the total and the nodes in position order', async () => {
    await seed([{ name: 'bravo', hosts: ['b2', 'b1'] }, { name: 'Alpha' }, { name: 'charlie' }, { name: 'Delta' }])

    expect(await names({})).toEqual({ names: ['Alpha', 'bravo', 'charlie', 'Delta'], total: 4 })
    expect(await names({ sort: { field: 'NAME', direction: 'DESC' } })).toEqual({
      names: ['Delta', 'charlie', 'bravo', 'Alpha'],
      total: 4
    })

    const answer = await gql(service, authorization, LIST, { search: `${PREFIX}bravo` })

    expect(answer.data?.['dbInstances']).toMatchObject({ items: [{ nodes: [{ host: 'b2' }, { host: 'b1' }] }] })
  })

  it('pages, and a page past the end is empty with the total unchanged', async () => {
    await seed([{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }, { name: 'e' }])

    expect(await names({ limit: 2 })).toEqual({ names: ['a', 'b'], total: 5 })
    expect(await names({ limit: 2, offset: 2 })).toEqual({ names: ['c', 'd'], total: 5 })
    expect(await names({ limit: 2, offset: 4 })).toEqual({ names: ['e'], total: 5 })
    expect(await names({ limit: 2, offset: 10 })).toEqual({ names: [], total: 5 })
  })

  it.each([
    ['a limit of 0', { limit: 0 }],
    ['a limit over 100', { limit: 101 }],
    ['a negative offset', { offset: -1 }],
    ['a datacenter filter that is no UUID', { idDatacenter: 'nope' }]
  ])('refuses %s with BAD_USER_INPUT', async (_label, variables) => {
    expect(codesOf(await gql(service, authorization, LIST, { search: PREFIX, ...variables }))).toEqual(['BAD_USER_INPUT'])
  })

  it('sorts by the dates, and breaks ties by id so that pages never repeat or skip a row', async () => {
    const same = new Date('2026-03-01T10:00:00Z')

    await seed([
      { name: 'one', createdAt: same, updatedAt: new Date('2026-05-01T10:00:00Z') },
      { name: 'two', createdAt: same, updatedAt: new Date('2026-04-01T10:00:00Z') },
      { name: 'three', createdAt: new Date('2026-02-01T10:00:00Z'), updatedAt: new Date('2026-06-01T10:00:00Z') }
    ])

    expect((await names({ sort: { field: 'CREATED_AT', direction: 'ASC' } })).names).toEqual(['three', 'one', 'two'])
    expect((await names({ sort: { field: 'CREATED_AT', direction: 'DESC' } })).names).toEqual(['two', 'one', 'three'])
    expect((await names({ sort: { field: 'UPDATED_AT', direction: 'ASC' } })).names).toEqual(['two', 'one', 'three'])
    expect((await names({ sort: { field: 'UPDATED_AT', direction: 'DESC' } })).names).toEqual(['three', 'one', 'two'])
  })

  it('narrows by engine, by an environment the instance serves and by the datacenter of a node, in the page and in the total', async () => {
    await seed([
      { name: 'pg-prod', engine: 'postgres', environments: ['production'] },
      { name: 'pg-stage', engine: 'postgres', environments: ['staging'], datacenter: datacenters.cloud },
      { name: 'redis-shared', engine: 'redis', environments: ['development', 'testing', 'staging', 'production'] },
      { name: 'redis-stage', engine: 'redis', environments: ['staging'], datacenter: datacenters.cloud },
      {
        name: 'multi',
        engine: 'mysql',
        topology: 'cluster',
        environments: ['testing', 'production'],
        datacenter: datacenters.home
      }
    ])
    await db
      .insertInto('dbInstanceNode')
      .values({
        idDbInstance: (
          await db.selectFrom('dbInstance').select('id').where('name', '=', `${PREFIX}multi`).executeTakeFirstOrThrow()
        ).id,
        idDatacenter: datacenters.cloud,
        position: 1
      })
      .execute()

    expect(await names({ engine: 'POSTGRES' })).toEqual({ names: ['pg-prod', 'pg-stage'], total: 2 })
    expect(await names({ engine: 'REDIS' })).toEqual({ names: ['redis-shared', 'redis-stage'], total: 2 })
    expect(await names({ environment: 'STAGING' })).toEqual({ names: ['pg-stage', 'redis-shared', 'redis-stage'], total: 3 })
    expect(await names({ environment: 'PRODUCTION' })).toEqual({ names: ['multi', 'pg-prod', 'redis-shared'], total: 3 })
    expect(await names({ environment: 'TESTING' })).toEqual({ names: ['multi', 'redis-shared'], total: 2 })
    expect(await names({ environment: 'DEVELOPMENT' })).toEqual({ names: ['redis-shared'], total: 1 })
    expect(await names({ idDatacenter: datacenters.cloud })).toEqual({ names: ['multi', 'pg-stage', 'redis-stage'], total: 3 })
    expect(await names({ idDatacenter: datacenters.home })).toEqual({ names: ['multi', 'pg-prod', 'redis-shared'], total: 3 })

    const provider = await db
      .insertInto('datacenterProvider')
      .values({ name: `${PREFIX}provider` })
      .returning('id')
      .executeTakeFirstOrThrow()
    await db.updateTable('datacenter').set({ idDatacenterProvider: provider.id }).where('id', '=', datacenters.cloud).execute()

    expect(await names({ idDatacenterProvider: provider.id })).toEqual({ names: ['multi', 'pg-stage', 'redis-stage'], total: 3 })
    expect(await names({ engine: 'REDIS', environment: 'STAGING', idDatacenter: datacenters.cloud })).toEqual({
      names: ['redis-stage'],
      total: 1
    })
    expect(await names({ engine: 'MONGODB' })).toEqual({ names: [], total: 0 })
    expect(await names({ engine: null, environment: null, idDatacenter: null })).toEqual({
      names: ['multi', 'pg-prod', 'pg-stage', 'redis-shared', 'redis-stage'],
      total: 5
    })
  })

  it('searches the name, the version, the replica set name, the SRV host and the host of any node, ignoring case', async () => {
    await seed([
      { name: 'by-name' },
      { name: 'one', version: `${PREFIX}V17.2` },
      { name: 'two', engine: 'mysql', replicaSetName: `${PREFIX}Rs-Alpha` } as never,
      { name: 'three', srvHost: `${PREFIX}cluster0.example.test` },
      { name: 'four', hosts: [`${PREFIX}first.example.test`, `${PREFIX}second.example.test`] },
      { name: 'five' }
    ])

    expect(await names({ search: `${PREFIX}BY-NAME` })).toEqual({ names: ['by-name'], total: 1 })
    expect(await names({ search: `${PREFIX}v17` })).toEqual({ names: ['one'], total: 1 })
    expect(await names({ search: `${PREFIX}rs-alpha` })).toEqual({ names: ['two'], total: 1 })
    expect(await names({ search: `${PREFIX}CLUSTER0` })).toEqual({ names: ['three'], total: 1 })
    expect(await names({ search: `${PREFIX}second` })).toEqual({ names: ['four'], total: 1 })
    expect(await names({ search: `  ${PREFIX}FIVE  ` })).toEqual({ names: ['five'], total: 1 })
    // an instance with two matching nodes is one row, and counted once
    expect(await names({ search: `${PREFIX}first.example` })).toEqual({ names: ['four'], total: 1 })
    expect((await names({ search: '   ', limit: 100 })).total).toBeGreaterThanOrEqual(6)
  })

  it('matches %, _ and \\ in a search as themselves, never as wildcards', async () => {
    await seed([
      { name: '100%' },
      { name: '100x' },
      { name: 'a_b' },
      { name: 'axb' },
      { name: 'back\\slash' },
      { name: 'backXslash' }
    ])

    expect((await names({ search: `${PREFIX}100%` })).names).toEqual(['100%'])
    expect((await names({ search: `${PREFIX}a_b` })).names).toEqual(['a_b'])
    expect((await names({ search: `${PREFIX}back\\slash` })).names).toEqual(['back\\slash'])
    expect((await names({ search: `${PREFIX}100` })).names).toEqual(['100%', '100x'])
  })

  it('shows every field of an instance in a list as the instance itself shows it', async () => {
    const created = (
      await gql(service, authorization, CREATE, {
        input: {
          engine: 'MONGODB',
          name: `${PREFIX}full`,
          topology: 'REPLICA_SET',
          replicaSetName: 'rs0',
          version: '8',
          environments: ['STAGING', 'DEVELOPMENT'],
          tls: true,
          srvHost: 's.example.test',
          params: { a: 1 },
          notes: 'n',
          nodes: [node(servers.home, 'a', 1), node(servers.cloud, 'b', 2)]
        }
      })
    ).data?.['createDbInstance'] as Record<string, unknown>
    const answer = await gql(
      service,
      authorization,
      `query ($search: String) { dbInstances(search: $search) { total items { ${FIELDS} } } }`,
      {
        search: `${PREFIX}full`
      }
    )

    expect(answer.data).toEqual({ dbInstances: { total: 1, items: [created] } })
  })

  it('refuses a search over 200 characters with BAD_USER_INPUT', async () => {
    expect(codesOf(await gql(service, authorization, LIST, { search: 'x'.repeat(201) }))).toEqual(['BAD_USER_INPUT'])
  })
})

describe('the sort of database instances', () => {
  const by = async (sort: unknown) => (await names({ sort })).names
  const key = (field: string, direction = 'ASC') => ({ field, direction })

  it("orders by the engine's name, not by the order the database declares the engines in", async () => {
    await seed([
      { name: 'a-redis', engine: 'redis' },
      { name: 'b-postgres', engine: 'postgres' },
      { name: 'c-mysql', engine: 'mysql' },
      { name: 'd-mongodb', engine: 'mongodb' }
    ])

    expect(await by([key('ENGINE')])).toEqual(['d-mongodb', 'c-mysql', 'b-postgres', 'a-redis'])
    expect(await by([key('ENGINE', 'DESC')])).toEqual(['a-redis', 'b-postgres', 'c-mysql', 'd-mongodb'])
  })

  it('orders by the topology in the order the database declares it in', async () => {
    await seed([
      { name: 'cluster', topology: 'cluster' },
      { name: 'sentinel', topology: 'sentinel' },
      { name: 'standalone', topology: 'standalone' },
      { name: 'sharded', topology: 'sharded' },
      { name: 'replica_set', topology: 'replica_set' }
    ])
    const declared = ['standalone', 'replica_set', 'sharded', 'cluster', 'sentinel']

    expect(await by([key('TOPOLOGY')])).toEqual(declared)
    expect(await by([key('TOPOLOGY', 'DESC')])).toEqual([...declared].reverse())
  })

  it('orders by the datacenter names, each once, in node order, ignoring case, an instance with no node last', async () => {
    const places = await db
      .insertInto('datacenter')
      .values(['alfa', 'Mike', 'zulu'].map((name) => ({ name: `${PREFIX}${name}`, region: 'rack 1' })))
      .returning(['id', 'name'])
      .execute()
    const place = (name: string) => places.find((row) => row.name === `${PREFIX}${name}`)?.id as string
    const ids = await seed(['none', 'mike-alfa', 'alfa-zulu', 'alfa-mike', 'alfa', 'zulu'].map((name) => ({ name, hosts: [] })))
    /** The nodes of an instance, written in the order of `nodes` but placed at the positions it gives. */
    const placeNodes = async (name: string, nodes: readonly (readonly [string, number])[]) => {
      await db
        .insertInto('dbInstanceNode')
        .values(
          nodes.map(([datacenter, position]) => ({
            idDbInstance: ids.get(name) as string,
            idDatacenter: place(datacenter),
            position
          }))
        )
        .execute()
    }

    // written alfa first, placed after Mike: the position decides
    await placeNodes('mike-alfa', [
      ['alfa', 1],
      ['Mike', 0]
    ])
    // alfa twice before zulu: counted once, it comes after "alfa, mike"; counted twice, it would come before
    await placeNodes('alfa-zulu', [
      ['alfa', 0],
      ['alfa', 1],
      ['zulu', 2]
    ])
    // alfa again after Mike: the first node of a datacenter places it
    await placeNodes('alfa-mike', [
      ['alfa', 0],
      ['Mike', 1],
      ['alfa', 2]
    ])
    await placeNodes('alfa', [['alfa', 0]])
    await placeNodes('zulu', [['zulu', 0]])

    const ascending = ['alfa', 'alfa-mike', 'alfa-zulu', 'mike-alfa', 'zulu']

    expect(await by([key('DATACENTERS')])).toEqual([...ascending, 'none'])
    expect(await by([key('DATACENTERS', 'DESC')])).toEqual([...[...ascending].reverse(), 'none'])
  })

  it('orders by the environments, compared one by one in the order the environment enum declares', async () => {
    await seed([
      { name: 'prod', environments: ['production'] },
      { name: 'dev-prod', environments: ['development', 'production'] },
      { name: 'dev', environments: ['development'] },
      { name: 'testing', environments: ['testing'] },
      { name: 'staging', environments: ['staging'] },
      { name: 'dev-testing', environments: ['development', 'testing'] }
    ])
    const ascending = ['dev', 'dev-testing', 'dev-prod', 'testing', 'staging', 'prod']

    expect(await by([key('ENVIRONMENTS')])).toEqual(ascending)
    expect(await by([key('ENVIRONMENTS', 'DESC')])).toEqual([...ascending].reverse())
  })

  it('orders by the number of nodes, as a number', async () => {
    const hosts = (count: number) => Array.from({ length: count }, (_value, index) => `n${count}-${index}.example.test`)

    await seed([
      { name: 'two', hosts: hosts(2) },
      { name: 'ten', hosts: hosts(10) },
      { name: 'none', hosts: [] },
      { name: 'one', hosts: hosts(1) }
    ])

    expect(await by([key('NODE_COUNT')])).toEqual(['none', 'one', 'two', 'ten'])
    expect(await by([key('NODE_COUNT', 'DESC')])).toEqual(['ten', 'two', 'one', 'none'])
  })

  it('applies several keys in order, each in its own direction, ties left broken by id in the direction of the last', async () => {
    await seed([
      { name: 'b', engine: 'postgres' },
      { name: 'd', engine: 'mysql' },
      { name: 'a', engine: 'postgres' },
      { name: 'c', engine: 'mysql' }
    ])

    expect(await by([key('ENGINE'), key('NAME', 'DESC')])).toEqual(['d', 'c', 'b', 'a'])
    expect(await by([key('ENGINE', 'DESC'), key('NAME')])).toEqual(['a', 'b', 'c', 'd'])
    expect(await by([key('ENGINE'), key('NODE_COUNT')])).toEqual(['d', 'c', 'b', 'a'])
    expect(await by([key('ENGINE'), key('NODE_COUNT', 'DESC')])).toEqual(['c', 'd', 'a', 'b'])
    expect(await by([key('ENGINE', 'DESC'), key('NODE_COUNT'), key('ENVIRONMENTS', 'DESC')])).toEqual(['a', 'b', 'c', 'd'])

    const sort = [key('ENGINE'), key('NAME')]

    expect((await names({ sort, limit: 3 })).names).toEqual(['c', 'd', 'a'])
    expect((await names({ sort, limit: 3, offset: 3 })).names).toEqual(['b'])
  })

  it.each([
    ['null', null],
    ['empty', []]
  ])('orders by name with a %s sort', async (_label, sort) => {
    await seed([{ name: 'bravo' }, { name: 'Alpha' }, { name: 'charlie' }])

    expect(await by(sort)).toEqual(['Alpha', 'bravo', 'charlie'])
  })

  it('refuses a field named twice with BAD_USER_INPUT', async () => {
    const answer = await gql(service, authorization, LIST, { sort: [key('ENGINE'), key('ENGINE')] })

    expect(codesOf(answer)).toEqual(['BAD_USER_INPUT'])
  })
})
