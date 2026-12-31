import { type DbEngine, type DbTopology, type Environment, ENVIRONMENTS } from '@axiumine/qpanel-common/db/schema'

import { AppError } from '../../errors/appError.mts'
import { normalizeHost } from '../../input/dns.mts'
import { readReferenceId } from '../../input/id.mts'
import { orInvalid, readNotes, readOptionalText, readRequiredText } from '../../input/text.mts'
import { readPort } from '../service/input.mts'

/** The caps of the instance's texts. The columns are unbounded `text`; these are the limits of this service, and the SPA's. */
export const DB_INSTANCE_NAME_MAX = 100
export const DB_INSTANCE_VERSION_MAX = 50
export const DB_INSTANCE_REPLICA_SET_NAME_MAX = 100
export const DB_NODE_ROLE_MAX = 100

/** The longest host: a host name of 253 characters (an IPv6 literal is shorter). */
export const DB_HOST_MAX = 253

/** The most nodes one instance has. */
export const DB_NODES_MAX = 50

/** The most host and port pairs one node listens on. */
export const DB_NODE_ADDRESSES_MAX = 32

/** What `params` may hold: at most this many bytes of JSON text, under keys of this shape. */
export const DB_PARAMS_MAX_BYTES = 4096
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u

/** The topologies each engine has. Anything else is `BAD_USER_INPUT`. */
export const TOPOLOGIES: Readonly<Record<DbEngine, readonly DbTopology[]>> = {
  mongodb: ['standalone', 'replica_set', 'sharded'],
  redis: ['standalone', 'replica_set', 'cluster', 'sentinel'],
  postgres: ['standalone', 'replica_set', 'cluster'],
  mysql: ['standalone', 'replica_set', 'cluster'],
  neo4j: ['standalone', 'cluster'],
  qdrant: ['standalone', 'cluster']
}

/**
 * The one topology of an engine that carries a `replicaSetName`: a MongoDB replica set (the set's name) and a Redis Sentinel
 * setup (the name of the master it watches). An engine that is not here has none.
 */
const NAMED_TOPOLOGY: Readonly<Partial<Record<DbEngine, DbTopology>>> = { mongodb: 'replica_set', redis: 'sentinel' }

/** One thing a node listens on, as an operation receives it: a part that is left out is the default. */
export interface DbNodeAddressInput {
  readonly host?: string | null
  readonly port?: number | null
}

/** One server of an instance as an operation receives it. */
export interface DbNodeInput {
  readonly idServer: string
  readonly addresses?: readonly DbNodeAddressInput[] | null
  readonly nodeRole?: string | null
}

/** A host and a port as they are stored: `null` for the server's address and for the engine's port. */
export interface DbNodeAddressValues {
  host: string | null
  port: number | null
}

/** A node, validated; `position`, the datacenter (the server's) and the instance are the caller's. */
export interface DbNodeValues {
  idServer: string
  nodeRole: string | null
  addresses: DbNodeAddressValues[]
}

/**
 * The fields of an instance as an operation receives them: every one may be absent. `name`, `topology`, `environments`, `tls` and
 * `params` take no `null` (their columns require a value); `version`, `replicaSetName`, `srvHost` and `notes` do (which clears them).
 */
export interface DbInstanceFieldsInput {
  readonly name?: string | null
  readonly version?: string | null
  readonly topology?: DbTopology | null
  readonly replicaSetName?: string | null
  readonly environments?: readonly Environment[] | null
  readonly tls?: boolean | null
  readonly srvHost?: string | null
  readonly params?: unknown
  readonly notes?: string | null
  readonly nodes?: readonly DbNodeInput[] | null
}

/** What `createDbInstance` receives: the schema makes the engine, the name, the topology, the environments and the nodes required. */
export type DbInstanceCreateInput = DbInstanceFieldsInput & {
  readonly engine: DbEngine
  readonly name: string
  readonly topology: DbTopology
  readonly environments: readonly Environment[]
  readonly nodes: readonly DbNodeInput[]
}

/** What `updateDbInstance` receives: every field may be absent. The engine is not one of them: an instance keeps its engine. */
export type DbInstanceUpdateInput = DbInstanceFieldsInput

/** The columns an operation writes, validated. A column that is absent here is not written. */
export interface DbInstanceValues {
  name?: string
  version?: string | null
  topology?: DbTopology
  replicaSetName?: string | null
  environments?: Environment[]
  tls?: boolean
  srvHost?: string | null
  /** The JSON text of the object, which is how the column is written. */
  params?: string
  notes?: string | null
}

/** What an operation writes: the instance's columns and, when it names them, the whole list of its nodes. */
export interface DbInstanceWrite<Values extends DbInstanceValues, Nodes = DbNodeValues[] | undefined> {
  readonly values: Values
  readonly nodes: Nodes
}

/** What the rules of an instance read: the fields that depend on each other. */
export interface DbInstanceShape {
  readonly engine: DbEngine
  readonly topology: DbTopology
  readonly replicaSetName: string | null
  readonly srvHost: string | null
}

/**
 * `BAD_USER_INPUT` unless the topology is one the engine has, a replica set name goes with a MongoDB replica set or a Redis
 * Sentinel setup and with nothing else, and an SRV host goes with MongoDB and with no other engine.
 */
export function assertCoherent({ engine, topology, replicaSetName, srvHost }: DbInstanceShape): void {
  if (!TOPOLOGIES[engine].includes(topology)) throw new AppError('BAD_USER_INPUT')

  if (replicaSetName !== null && NAMED_TOPOLOGY[engine] !== topology) throw new AppError('BAD_USER_INPUT')

  if (srvHost !== null && engine !== 'mongodb') throw new AppError('BAD_USER_INPUT')
}

/** A standalone instance is one server, whatever the engine: `BAD_USER_INPUT` unless it has exactly one node. */
export function assertNodeCount(topology: DbTopology, nodeCount: number): void {
  if (topology === 'standalone' && nodeCount !== 1) throw new AppError('BAD_USER_INPUT')
}

/** The name, trimmed, 1 to 100 characters. A `null` (an update that names the field and gives no value) is as blank as `''`. */
export function readDbInstanceName(raw: string | null): string {
  return readRequiredText(raw ?? '', DB_INSTANCE_NAME_MAX)
}

/** An optional text: trimmed, `null` for a blank one and for a `null`, `BAD_USER_INPUT` for one over `max` characters. */
function readOptional(raw: string | null, max: number): string | null {
  return raw === null ? null : readOptionalText(raw, max)
}

/**
 * The environments an instance serves, in the order of the database's enum, which is how they are stored and answered.
 * `BAD_USER_INPUT` for an empty list (an instance serves at least one environment) and for one that names an environment twice.
 */
export function readEnvironments(raw: readonly Environment[]): Environment[] {
  const environments = ENVIRONMENTS.filter((environment) => raw.includes(environment))

  if (raw.length === 0 || environments.length !== raw.length) throw new AppError('BAD_USER_INPUT')

  return environments
}

/** A host or an IP literal as `normalizeHost` stores it, or `BAD_USER_INPUT`. */
export function readHost(raw: string): string {
  return orInvalid(normalizeHost(readRequiredText(raw, DB_HOST_MAX)))
}

/** A host that may be left out (`srvHost`, a node's address): as `readHost` reads it, or `null` for a blank one. */
function readOptionalHost(raw: string | null): string | null {
  const text = readOptional(raw, DB_HOST_MAX)

  return text === null ? null : orInvalid(normalizeHost(text))
}

/** `true` for a string a `jsonb` value can hold: no NUL (PostgreSQL refuses it) and no lone surrogate (which JSON escapes as `\ud800`, also refused). */
function isStorableText(text: string): boolean {
  return !text.includes('\u0000') && text.isWellFormed()
}

/**
 * The `params` of an instance: a flat JSON object, every key a letter and then up to 63 letters, digits and underscores, every value a
 * string, a finite number or a boolean, at most 4096 bytes as JSON text. `BAD_USER_INPUT` for anything else (a `null`, an array, a
 * nested value, a key like `__proto__`). Answers the JSON text, which is how the column is written.
 */
export function readParams(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new AppError('BAD_USER_INPUT')

  const params: Record<string, string | number | boolean> = {}

  for (const [key, value] of Object.entries(raw)) {
    const isValue = typeof value === 'boolean' || Number.isFinite(value) || (typeof value === 'string' && isStorableText(value))

    if (!PARAM_KEY.test(key) || !isValue) throw new AppError('BAD_USER_INPUT')

    params[key] = value
  }

  const json = JSON.stringify(params)

  if (Buffer.byteLength(json) > DB_PARAMS_MAX_BYTES) throw new AppError('BAD_USER_INPUT')

  return json
}

/**
 * What a node listens on: up to 32 host and port pairs, none written twice. A blank or absent host and an absent port are `null`,
 * the default. No list is the same as an empty one: the node listens on the defaults alone.
 */
function readAddresses(raw: readonly DbNodeAddressInput[]): DbNodeAddressValues[] {
  if (raw.length > DB_NODE_ADDRESSES_MAX) throw new AppError('BAD_USER_INPUT')

  const addresses = raw.map(({ host, port }) => ({
    host: readOptionalHost(host ?? null),
    port: typeof port === 'number' ? readPort(port) : null
  }))

  if (new Set(addresses.map(({ host, port }) => JSON.stringify([host, port]))).size < addresses.length) {
    throw new AppError('BAD_USER_INPUT')
  }

  return addresses
}

/**
 * One node, validated: a UUID for the server (whether it exists is the caller's to check), in lower case as the database answers
 * it, its addresses and a free role.
 */
function readNode(raw: DbNodeInput): DbNodeValues {
  return {
    idServer: readReferenceId(raw.idServer).toLowerCase(),
    nodeRole: readOptional(raw.nodeRole ?? null, DB_NODE_ROLE_MAX),
    addresses: readAddresses(raw.addresses ?? [])
  }
}

/** The node list: 1 to 50 nodes, each valid. An instance with no server cannot be connected to, so an empty list is refused. */
export function readNodes(raw: readonly DbNodeInput[]): DbNodeValues[] {
  if (raw.length < 1 || raw.length > DB_NODES_MAX) throw new AppError('BAD_USER_INPUT')

  return raw.map(readNode)
}

/**
 * The columns the input names besides the name, the environments and the nodes, each validated. `topology`, `tls` and `params` take no
 * `null`. A field the input does not name is not in the answer, so it is not written.
 */
function readDbInstanceFields(input: DbInstanceFieldsInput): DbInstanceValues {
  const values: DbInstanceValues = {}

  if (input.version !== undefined) values.version = readOptional(input.version, DB_INSTANCE_VERSION_MAX)
  if (input.topology !== undefined) values.topology = orInvalid(input.topology)
  if (input.replicaSetName !== undefined) {
    values.replicaSetName = readOptional(input.replicaSetName, DB_INSTANCE_REPLICA_SET_NAME_MAX)
  }
  if (input.tls !== undefined) values.tls = orInvalid(input.tls)
  if (input.srvHost !== undefined) values.srvHost = readOptionalHost(input.srvHost)
  if (input.params !== undefined) values.params = readParams(input.params)
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return values
}

/**
 * The instance to insert and its nodes. The engine, the topology, the replica set name and the SRV host must go together
 * (`assertCoherent`), and a standalone instance has one node (`assertNodeCount`).
 */
export function readDbInstanceCreate(
  input: DbInstanceCreateInput
): DbInstanceWrite<
  DbInstanceValues & { engine: DbEngine; name: string; topology: DbTopology; environments: Environment[] },
  DbNodeValues[]
> {
  const values = {
    ...readDbInstanceFields(input),
    engine: input.engine,
    name: readDbInstanceName(input.name),
    topology: input.topology,
    environments: readEnvironments(input.environments)
  }

  assertCoherent({
    engine: values.engine,
    topology: values.topology,
    replicaSetName: values.replicaSetName ?? null,
    srvHost: values.srvHost ?? null
  })

  const nodes = readNodes(input.nodes)

  assertNodeCount(values.topology, nodes.length)

  return { values, nodes }
}

/**
 * The columns `updateDbInstance` sets and, when the input names `nodes`, the list that replaces the old one: only what the input names.
 * The rules that join several fields (`assertCoherent`, `assertNodeCount`) need the instance as it is, so the caller applies them
 * to the merge.
 */
export function readDbInstanceUpdate(input: DbInstanceUpdateInput): DbInstanceWrite<DbInstanceValues> {
  return {
    values: {
      ...readDbInstanceFields(input),
      ...(input.name === undefined ? {} : { name: readDbInstanceName(input.name) }),
      ...(input.environments === undefined ? {} : { environments: readEnvironments(orInvalid(input.environments)) })
    },
    nodes: input.nodes === undefined ? undefined : readNodes(orInvalid(input.nodes))
  }
}
