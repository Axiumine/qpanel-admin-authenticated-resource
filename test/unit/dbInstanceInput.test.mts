import type { DbEngine, DbTopology } from '@axiumine/qpanel-common/db/schema'
import { describe, expect, it } from 'vitest'

import {
  assertCoherent,
  assertNodeCount,
  DB_HOST_MAX,
  DB_INSTANCE_NAME_MAX,
  DB_INSTANCE_REPLICA_SET_NAME_MAX,
  DB_INSTANCE_VERSION_MAX,
  DB_NODE_ADDRESSES_MAX,
  DB_NODE_ROLE_MAX,
  DB_NODES_MAX,
  DB_PARAMS_MAX_BYTES,
  readDbInstanceCreate,
  readDbInstanceName,
  readDbInstanceUpdate,
  readEnvironments,
  readHost,
  readNodes,
  readParams,
  TOPOLOGIES
} from '../../src/modules/dbInstance/input.mts'
import { toDbInstance } from '../../src/modules/dbInstance/model.mts'

const BAD_USER_INPUT = expect.objectContaining({ code: 'BAD_USER_INPUT' }) as unknown

const DC = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const DC2 = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
/** A host name of exactly 253 characters: three labels of 63 and a last one of 61. */
const HOST_253 = [...'abc'.split('').map((letter) => letter.repeat(63)), 'd'.repeat(61)].join('.')

const SRV = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0004'
const NODE = { idServer: SRV, addresses: [{ host: 'db1.example.test', port: 5432 }] }
/** `NODE` as `readNodes` answers it. */
const READ = { idServer: SRV, nodeRole: null, addresses: [{ host: 'db1.example.test', port: 5432 }] }

describe('the topologies of each engine', () => {
  it('are the ones of the brief', () => {
    expect(TOPOLOGIES).toStrictEqual({
      mongodb: ['standalone', 'replica_set', 'sharded'],
      redis: ['standalone', 'replica_set', 'cluster', 'sentinel'],
      postgres: ['standalone', 'replica_set', 'cluster'],
      mysql: ['standalone', 'replica_set', 'cluster'],
      neo4j: ['standalone', 'cluster'],
      qdrant: ['standalone', 'cluster']
    })
  })
})

describe('assertCoherent', () => {
  const engines: DbEngine[] = ['mongodb', 'redis', 'postgres', 'mysql', 'neo4j', 'qdrant']
  const topologies: DbTopology[] = ['standalone', 'replica_set', 'sharded', 'cluster', 'sentinel']
  const combinations = engines.flatMap((engine) => topologies.map((topology) => [engine, topology] as const))

  it.each(combinations)('%s with %s: the engine either has that topology or the instance is refused', (engine, topology) => {
    const check = () => assertCoherent({ engine, topology, replicaSetName: null, srvHost: null })

    if (TOPOLOGIES[engine].includes(topology)) expect(check).not.toThrow()
    else expect(check).toThrow(BAD_USER_INPUT)
  })

  it.each(combinations)(
    '%s with %s: a replica set name goes with a MongoDB replica set or a Redis Sentinel setup and with nothing else',
    (engine, topology) => {
      const check = () => assertCoherent({ engine, topology, replicaSetName: 'rs0', srvHost: null })
      const named = (engine === 'mongodb' && topology === 'replica_set') || (engine === 'redis' && topology === 'sentinel')

      if (named) expect(check).not.toThrow()
      else expect(check).toThrow(BAD_USER_INPUT)
    }
  )

  it.each(combinations)('%s with %s: an SRV host goes with MongoDB and with no other engine', (engine, topology) => {
    const check = () => assertCoherent({ engine, topology, replicaSetName: null, srvHost: 'cluster0.example.test' })

    if (engine === 'mongodb' && TOPOLOGIES.mongodb.includes(topology)) expect(check).not.toThrow()
    else expect(check).toThrow(BAD_USER_INPUT)
  })
})

describe('assertNodeCount', () => {
  it.each([0, 2, 50])('refuses a standalone instance with %i nodes', (count) => {
    expect(() => assertNodeCount('standalone', count)).toThrow(BAD_USER_INPUT)
  })

  it('takes a standalone instance with one node', () => {
    expect(() => assertNodeCount('standalone', 1)).not.toThrow()
  })

  it.each(['replica_set', 'sharded', 'cluster', 'sentinel'] as const)(
    'does not count the nodes of a %s instance',
    (topology) => {
      for (const count of [1, 2, 50]) expect(() => assertNodeCount(topology, count)).not.toThrow()
    }
  )
})

describe('readDbInstanceName', () => {
  it('trims, and takes 1 to 100 characters', () => {
    expect(DB_INSTANCE_NAME_MAX).toBe(100)
    expect(readDbInstanceName('  pg-main  ')).toBe('pg-main')
    expect(readDbInstanceName('x'.repeat(100))).toHaveLength(100)
    expect(() => readDbInstanceName('x'.repeat(101))).toThrow(BAD_USER_INPUT)
  })

  it.each([[''], ['   '], [null], ['a\u0000b']])('refuses %j: an instance has a name', (raw) => {
    expect(() => readDbInstanceName(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readHost', () => {
  it('stores the host as normalizeHost does, trimmed', () => {
    expect(DB_HOST_MAX).toBe(253)
    expect(readHost('  DB1.Example.Test  ')).toBe('db1.example.test')
    expect(readHost('10.0.0.5')).toBe('10.0.0.5')
  })

  it('caps the text at 253 characters before the host is read, so a name with a final dot that makes 254 is refused', () => {
    expect(HOST_253).toHaveLength(253)
    expect(readHost(HOST_253)).toBe(HOST_253)
    expect(() => readHost(`${HOST_253}.`)).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['nothing', ''],
    ['blanks', '   '],
    ['a scheme', 'http://db1'],
    ['a port', 'db1:5432'],
    ['254 characters', 'a'.repeat(254)]
  ])('refuses %s', (_label, raw) => {
    expect(() => readHost(raw)).toThrow(BAD_USER_INPUT)
  })
})

describe('readParams', () => {
  it('answers the JSON text of a flat object of strings, numbers and booleans', () => {
    expect(readParams({})).toBe('{}')
    expect(
      readParams({ authSource: 'admin', retryWrites: true, maxPoolSize: 20, ratio: 1.5, zero: 0, off: false, neg: -1 })
    ).toBe('{"authSource":"admin","retryWrites":true,"maxPoolSize":20,"ratio":1.5,"zero":0,"off":false,"neg":-1}')
    expect(readParams({ emoji: 'ok 🚀', quote: 'a"b\\c' })).toBe('{"emoji":"ok 🚀","quote":"a\\"b\\\\c"}')
  })

  it.each([
    ['a letter', 'a'],
    ['a capital, digits and underscores', 'A1_b'],
    ['a name of 64 characters', `a${'b'.repeat(63)}`],
    ['a name that other code might take for a built-in', 'constructor']
  ])('accepts a key that is %s', (_label, key) => {
    expect(readParams({ [key]: 1 })).toBe(JSON.stringify({ [key]: 1 }))
  })

  it.each([
    ['nothing', ''],
    ['a digit first', '1a'],
    ['an underscore first', '_a'],
    ['a hyphen', 'a-b'],
    ['a space', 'a b'],
    ['a dot', 'a.b'],
    ['a non-ASCII letter', 'é'],
    ['65 characters', `a${'b'.repeat(64)}`],
    ['a trailing newline', 'a\n']
  ])('refuses a key that is %s', (_label, key) => {
    expect(() => readParams({ [key]: 1 })).toThrow(BAD_USER_INPUT)
  })

  it('refuses __proto__, which JSON.parse makes an own key', () => {
    expect(() => readParams(JSON.parse('{"__proto__": 1}') as unknown)).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'x'],
    ['a number', 1],
    ['a boolean', true],
    ['an array', ['a']],
    ['an empty array', []]
  ])('refuses %s in place of the object', (_label, raw) => {
    expect(() => readParams(raw)).toThrow(BAD_USER_INPUT)
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an object', { b: 1 }],
    ['an array', [1]],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['a bigint', 1n],
    ['a NUL in a string', 'a\u0000b'],
    ['a lone surrogate', 'a\ud800b']
  ])('refuses %s as a value', (_label, value) => {
    expect(() => readParams({ a: value })).toThrow(BAD_USER_INPUT)
  })

  it('takes 4096 bytes of JSON and refuses 4097, counting bytes and not characters', () => {
    expect(DB_PARAMS_MAX_BYTES).toBe(4096)
    // `{"k":"` and `"}` are 8 bytes
    expect(Buffer.byteLength(readParams({ k: 'x'.repeat(4088) }))).toBe(4096)
    expect(() => readParams({ k: 'x'.repeat(4089) })).toThrow(BAD_USER_INPUT)
    expect(Buffer.byteLength(readParams({ k: 'é'.repeat(2044) }))).toBe(4096)
    expect(() => readParams({ k: 'é'.repeat(2045) })).toThrow(BAD_USER_INPUT)
  })
})

describe('readNodes', () => {
  const address = (entry: { host?: string | null; port?: number | null }) =>
    readNodes([{ idServer: SRV, addresses: [entry] }])[0]?.addresses[0]

  it('answers each node validated, in order, the server id in lower case', () => {
    expect(
      readNodes([
        { idServer: SRV.toUpperCase(), addresses: [{ host: ' DB1.Example.Test ', port: 5432 }], nodeRole: ' primary ' },
        { idServer: DC2 }
      ])
    ).toStrictEqual([
      { idServer: SRV, nodeRole: 'primary', addresses: [{ host: 'db1.example.test', port: 5432 }] },
      { idServer: DC2, nodeRole: null, addresses: [] }
    ])
    expect(readNodes([{ idServer: SRV, addresses: null }])[0]?.addresses).toStrictEqual([])
  })

  it('takes 1 to 50 nodes', () => {
    expect(DB_NODES_MAX).toBe(50)
    expect(readNodes([NODE])).toHaveLength(1)
    expect(readNodes(Array.from({ length: 50 }, () => NODE))).toHaveLength(50)
    expect(() => readNodes([])).toThrow(BAD_USER_INPUT)
    expect(() => readNodes(Array.from({ length: 51 }, () => NODE))).toThrow(BAD_USER_INPUT)
  })

  it('clears a role with null or a blank text, and caps it at 100 characters', () => {
    expect(DB_NODE_ROLE_MAX).toBe(100)
    expect(readNodes([{ ...NODE, nodeRole: null }])[0]?.nodeRole).toBeNull()
    expect(readNodes([{ ...NODE, nodeRole: '  ' }])[0]?.nodeRole).toBeNull()
    expect(readNodes([{ ...NODE, nodeRole: 'r'.repeat(100) }])[0]?.nodeRole).toHaveLength(100)
    expect(() => readNodes([{ ...NODE, nodeRole: 'r'.repeat(101) }])).toThrow(BAD_USER_INPUT)
  })

  it('reads a part of an address that is absent, null or blank as the default', () => {
    expect(address({})).toStrictEqual({ host: null, port: null })
    expect(address({ host: null, port: null })).toStrictEqual({ host: null, port: null })
    expect(address({ host: '  ', port: 6380 })).toStrictEqual({ host: null, port: 6380 })
    expect(address({ host: '10.0.0.6' })).toStrictEqual({ host: '10.0.0.6', port: null })
  })

  it('takes ports 1 to 65535', () => {
    expect(address({ port: 1 })?.port).toBe(1)
    expect(address({ port: 65_535 })?.port).toBe(65_535)
    expect(() => address({ port: 0 })).toThrow(BAD_USER_INPUT)
    expect(() => address({ port: 65_536 })).toThrow(BAD_USER_INPUT)
  })

  it('takes up to 32 addresses, none written twice', () => {
    const ports = (count: number) => Array.from({ length: count }, (_, index) => ({ port: index + 1 }))

    expect(DB_NODE_ADDRESSES_MAX).toBe(32)
    expect(readNodes([{ idServer: SRV, addresses: ports(32) }])[0]?.addresses).toHaveLength(32)
    expect(() => readNodes([{ idServer: SRV, addresses: ports(33) }])).toThrow(BAD_USER_INPUT)
    expect(() => readNodes([{ idServer: SRV, addresses: [{ host: 'a' }, { host: ' A ' }] }])).toThrow(BAD_USER_INPUT)
    expect(() => readNodes([{ idServer: SRV, addresses: [{}, { host: '' }] }])).toThrow(BAD_USER_INPUT)
    expect(
      readNodes([{ idServer: SRV, addresses: [{ host: 'a' }, { host: 'a', port: 2 }, { port: 2 }] }])[0]?.addresses
    ).toHaveLength(3)
  })

  it.each([
    ['a server id that is no UUID', { ...NODE, idServer: 'nope' }],
    ['a host with a scheme', { idServer: SRV, addresses: [{ host: 'https://db1' }] }],
    ['a bad node after a good one', { idServer: SRV, addresses: [{ host: 'a b' }] }]
  ])('refuses %s', (_label, node) => {
    expect(() => readNodes([NODE, node])).toThrow(BAD_USER_INPUT)
  })
})

describe('readEnvironments', () => {
  it.each([
    ['one', ['staging'], ['staging']],
    ['two in the other order', ['production', 'testing'], ['testing', 'production']],
    [
      'all four, shuffled',
      ['production', 'development', 'staging', 'testing'],
      ['development', 'testing', 'staging', 'production']
    ]
  ] as const)('answers %s in the order of the enum', (_label, raw, expected) => {
    expect(readEnvironments(raw)).toStrictEqual(expected)
  })

  it('leaves the list it is given as it was', () => {
    const raw = ['production', 'development'] as const

    readEnvironments(raw)

    expect(raw).toStrictEqual(['production', 'development'])
  })

  it.each([
    ['an empty list', []],
    ['an environment named twice', ['testing', 'testing']],
    ['a repeat among others', ['development', 'production', 'development']],
    ['all four and one again', ['development', 'testing', 'staging', 'production', 'testing']],
    ['a name that is no environment', ['qa']],
    ['a name that is no environment beside one that is', ['testing', 'qa']]
  ])('refuses %s', (_label, raw) => {
    expect(() => readEnvironments(raw as never)).toThrow(BAD_USER_INPUT)
  })
})

describe('readDbInstanceCreate', () => {
  const MINIMAL = {
    engine: 'postgres',
    name: ' pg-main ',
    topology: 'standalone',
    environments: ['testing'],
    nodes: [NODE]
  } as const

  it('writes the columns the input names, with the engine, the name, the topology and the environments always there, and the nodes apart', () => {
    expect(readDbInstanceCreate(MINIMAL)).toStrictEqual({
      values: { engine: 'postgres', name: 'pg-main', topology: 'standalone', environments: ['testing'] },
      nodes: [READ]
    })
    expect(
      readDbInstanceCreate({
        engine: 'mongodb',
        name: 'mongo',
        topology: 'replica_set',
        version: ' 8.0 ',
        replicaSetName: ' rs0 ',
        environments: ['production', 'development'],
        tls: true,
        srvHost: ' Cluster0.Example.Test ',
        params: { authSource: 'admin' },
        notes: ' n ',
        nodes: [NODE]
      }).values
    ).toStrictEqual({
      engine: 'mongodb',
      name: 'mongo',
      topology: 'replica_set',
      version: '8.0',
      replicaSetName: 'rs0',
      environments: ['development', 'production'],
      tls: true,
      srvHost: 'cluster0.example.test',
      params: '{"authSource":"admin"}',
      notes: 'n'
    })
  })

  it.each(['mongodb', 'redis', 'postgres', 'mysql'] as const)(
    'refuses a standalone %s instance with two nodes, and takes two on a replica set',
    (engine) => {
      const two = { ...MINIMAL, engine, nodes: [NODE, NODE] }

      expect(() => readDbInstanceCreate(two)).toThrow(BAD_USER_INPUT)
      expect(readDbInstanceCreate({ ...two, topology: 'replica_set' }).nodes).toHaveLength(2)
    }
  )

  it.each(['neo4j', 'qdrant'] as const)(
    'refuses a standalone %s instance with two nodes, and takes two on a cluster',
    (engine) => {
      const two = { ...MINIMAL, engine, nodes: [NODE, NODE] }

      expect(() => readDbInstanceCreate(two)).toThrow(BAD_USER_INPUT)
      expect(readDbInstanceCreate({ ...two, topology: 'cluster' }).nodes).toHaveLength(2)
    }
  )

  it('takes the master name of a Redis Sentinel setup, and a Redis replica set without a name', () => {
    expect(
      readDbInstanceCreate({ ...MINIMAL, engine: 'redis', topology: 'sentinel', replicaSetName: ' mymaster ' }).values
        .replicaSetName
    ).toBe('mymaster')
    expect(readDbInstanceCreate({ ...MINIMAL, engine: 'redis', topology: 'replica_set' }).values.topology).toBe('replica_set')
  })

  it.each(['postgres', 'mysql', 'redis'] as const)(
    'takes a null or blank SRV host on a %s instance, which has none',
    (engine) => {
      expect(readDbInstanceCreate({ ...MINIMAL, engine, srvHost: null }).values.srvHost).toBeNull()
      expect(readDbInstanceCreate({ ...MINIMAL, engine, srvHost: '  ' }).values.srvHost).toBeNull()
    }
  )

  it('clears an optional field with null or a blank text', () => {
    expect(readDbInstanceCreate({ ...MINIMAL, version: null, srvHost: ' ', notes: '' }).values).toStrictEqual({
      engine: 'postgres',
      name: 'pg-main',
      topology: 'standalone',
      environments: ['testing'],
      version: null,
      srvHost: null,
      notes: null
    })
  })

  it.each([
    ['a blank name', { name: ' ' }],
    ['a topology the engine does not have', { topology: 'sharded' }],
    ['no environment', { environments: [] }],
    ['an environment named twice', { environments: ['staging', 'staging'] }],
    ['a replica set name on a PostgreSQL instance', { replicaSetName: 'rs0' }],
    ['a replica set name on a Redis replica set', { engine: 'redis', topology: 'replica_set', replicaSetName: 'mymaster' }],
    ['an SRV host on a PostgreSQL instance', { srvHost: 'cluster0.example.test' }],
    ['an SRV host on a MySQL instance', { engine: 'mysql', srvHost: 'cluster0.example.test' }],
    ['an SRV host on a Redis instance', { engine: 'redis', srvHost: 'cluster0.example.test' }],
    ['a null tls', { tls: null }],
    ['null params', { params: null }],
    ['params that are nested', { params: { a: { b: 1 } } }],
    ['no node', { nodes: [] }],
    ['a bad node', { nodes: [{ idServer: SRV, addresses: [{ port: 0 }] }] }],
    ['a srv host with a scheme', { engine: 'mongodb', srvHost: 'mongodb+srv://x' }],
    ['a version over 50 characters', { version: 'v'.repeat(51) }],
    ['a replica set name over 100 characters', { engine: 'mongodb', topology: 'replica_set', replicaSetName: 'r'.repeat(101) }],
    ['notes over 10000 characters', { notes: 'n'.repeat(10_001) }]
  ])('refuses %s', (_label, change) => {
    expect(() => readDbInstanceCreate({ ...MINIMAL, ...change } as never)).toThrow(BAD_USER_INPUT)
  })

  it('caps the SRV host at 253 characters before the host is read', () => {
    const mongo = { ...MINIMAL, engine: 'mongodb' } as const

    expect(readDbInstanceCreate({ ...mongo, srvHost: HOST_253 }).values.srvHost).toBe(HOST_253)
    expect(() => readDbInstanceCreate({ ...mongo, srvHost: `${HOST_253}.` })).toThrow(BAD_USER_INPUT)
  })

  it('takes a version of 50 characters, a replica set name of 100 and notes of 10000', () => {
    expect(DB_INSTANCE_VERSION_MAX).toBe(50)
    expect(DB_INSTANCE_REPLICA_SET_NAME_MAX).toBe(100)
    expect(readDbInstanceCreate({ ...MINIMAL, version: 'v'.repeat(50) }).values.version).toHaveLength(50)
    expect(
      readDbInstanceCreate({ ...MINIMAL, engine: 'mongodb', topology: 'replica_set', replicaSetName: 'r'.repeat(100) }).values
        .replicaSetName
    ).toHaveLength(100)
    expect(readDbInstanceCreate({ ...MINIMAL, notes: 'n'.repeat(10_000) }).values.notes).toHaveLength(10_000)
  })
})

describe('readDbInstanceUpdate', () => {
  it('writes nothing when the input names nothing, and only the columns it names otherwise', () => {
    expect(readDbInstanceUpdate({})).toStrictEqual({ values: {}, nodes: undefined })
    expect(readDbInstanceUpdate({ name: ' B ' }).values).toStrictEqual({ name: 'B' })
    expect(readDbInstanceUpdate({ version: ' 17 ' }).values).toStrictEqual({ version: '17' })
    expect(readDbInstanceUpdate({ topology: 'cluster' }).values).toStrictEqual({ topology: 'cluster' })
    expect(readDbInstanceUpdate({ replicaSetName: ' rs1 ' }).values).toStrictEqual({ replicaSetName: 'rs1' })
    expect(readDbInstanceUpdate({ environments: ['staging', 'testing'] }).values).toStrictEqual({
      environments: ['testing', 'staging']
    })
    expect(readDbInstanceUpdate({ tls: false }).values).toStrictEqual({ tls: false })
    expect(readDbInstanceUpdate({ srvHost: ' A.Example.Test ' }).values).toStrictEqual({ srvHost: 'a.example.test' })
    expect(readDbInstanceUpdate({ params: { a: 1 } }).values).toStrictEqual({ params: '{"a":1}' })
    expect(readDbInstanceUpdate({ notes: ' n ' }).values).toStrictEqual({ notes: 'n' })
  })

  it('answers the node list apart, validated, when the input names it', () => {
    expect(
      readDbInstanceUpdate({ nodes: [{ idServer: SRV, addresses: [{ host: 'DB1.example.test', port: 5432 }] }] })
    ).toStrictEqual({ values: {}, nodes: [READ] })
  })

  it('clears the version, the replica set name, the SRV host and the notes with null or a blank text', () => {
    expect(readDbInstanceUpdate({ version: null, replicaSetName: null, srvHost: null, notes: null }).values).toStrictEqual({
      version: null,
      replicaSetName: null,
      srvHost: null,
      notes: null
    })
    expect(readDbInstanceUpdate({ version: ' ', replicaSetName: ' ', srvHost: ' ', notes: ' ' }).values).toStrictEqual({
      version: null,
      replicaSetName: null,
      srvHost: null,
      notes: null
    })
  })

  it.each([
    ['a null name', { name: null }],
    ['a blank name', { name: ' ' }],
    ['a null topology', { topology: null }],
    ['null environments', { environments: null }],
    ['an empty list of environments', { environments: [] }],
    ['an environment named twice', { environments: ['production', 'production'] }],
    ['a null tls', { tls: null }],
    ['null params', { params: null }],
    ['null nodes', { nodes: null }],
    ['an empty node list', { nodes: [] }],
    ['a bad node', { nodes: [{ idServer: SRV, addresses: [{ host: 'a b' }] }] }],
    ['a bad host in srvHost', { srvHost: 'a b' }],
    ['params with an array', { params: [1] }]
  ])('refuses %s', (_label, change) => {
    expect(() => readDbInstanceUpdate(change as never)).toThrow(BAD_USER_INPUT)
  })
})

describe('toDbInstance', () => {
  it('answers the columns, the nodes in the order given, and the timestamps as ISO text', () => {
    const created = new Date('2026-11-28T10:00:00.123Z')
    const updated = new Date('2026-11-28T11:30:00.456Z')
    const node = (id: string, host: string, position: number) => ({
      id,
      idDbInstance: 'i',
      idDatacenter: DC,
      datacenterName: 'Hetzner',
      idServer: null,
      server: undefined,
      addresses: [{ host, port: null }],
      nodeRole: null,
      position,
      createdAt: created,
      updatedAt: updated
    })

    const answered = (id: string, host: string, position: number) => ({
      id,
      idDatacenter: DC,
      datacenterName: 'Hetzner',
      idServer: null,
      serverName: null,
      addresses: [{ host, port: 5432, customHost: host, customPort: null }],
      host,
      port: 5432,
      nodeRole: null,
      position
    })

    expect(
      toDbInstance(
        {
          id: 'i',
          engine: 'postgres',
          name: 'pg',
          version: '17',
          topology: 'cluster',
          replicaSetName: null,
          environments: ['testing', 'staging'],
          tls: true,
          srvHost: null,
          params: { a: 1 },
          notes: 'n',
          createdAt: created,
          updatedAt: updated
        },
        [node('n2', 'b', 7), node('n1', 'a', 3)]
      )
    ).toStrictEqual({
      id: 'i',
      engine: 'postgres',
      name: 'pg',
      version: '17',
      topology: 'cluster',
      replicaSetName: null,
      environments: ['testing', 'staging'],
      tls: true,
      srvHost: null,
      params: { a: 1 },
      notes: 'n',
      nodes: [answered('n2', 'b', 7), answered('n1', 'a', 3)],
      createdAt: '2026-11-28T10:00:00.123Z',
      updatedAt: '2026-11-28T11:30:00.456Z'
    })
  })
})
