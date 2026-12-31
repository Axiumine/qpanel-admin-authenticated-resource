import { defaultServerAddress } from '@axiumine/qpanel-common/connection/defaults'
import type { Database, DbEngine, DbTopology, Environment } from '@axiumine/qpanel-common/db/schema'
import { type ExpressionBuilder, type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { orBadReference, orNotFound, readId, readReferenceId } from '../../input/id.mts'
import { ifGiven } from '../../input/text.mts'
import {
  containing,
  type DayRangeArg,
  equalFilter,
  type FilterConditions,
  instantFilter,
  intFilter,
  type IntRangeArg,
  narrowByFilter,
  orderBySort,
  type Page,
  type PagingArgs,
  readPaging,
  readSearchPattern,
  readSort,
  type SortArg,
  type SortExpressions,
  textFilter
} from '../../lists/lists.mts'
import { serversById } from '../server/query.mts'
import {
  assertCoherent,
  assertNodeCount,
  type DbInstanceCreateInput,
  type DbInstanceUpdateInput,
  type DbNodeValues,
  readDbInstanceCreate,
  readDbInstanceUpdate
} from './input.mts'
import { type DbInstanceView, type DbNodeRow, toDbInstance } from './model.mts'

export type DbInstanceSortField =
  'NAME' | 'ENGINE' | 'TOPOLOGY' | 'DATACENTERS' | 'ENVIRONMENTS' | 'NODE_COUNT' | 'CREATED_AT' | 'UPDATED_AT'

export interface DbInstanceFilter {
  readonly name?: string | null
  readonly engine?: DbEngine | null
  readonly topology?: DbTopology | null
  readonly datacenter?: string | null
  readonly environment?: Environment | null
  readonly nodeCount?: IntRangeArg | null
  readonly createdAt?: DayRangeArg | null
}

export interface DbInstancesArgs extends PagingArgs {
  readonly search?: string | null
  readonly filter?: DbInstanceFilter | null
  readonly sort?: readonly SortArg<DbInstanceSortField>[] | null
  readonly engine?: DbEngine | null
  readonly environment?: Environment | null
  readonly idDatacenter?: string | null
  readonly idDatacenterProvider?: string | null
}

/**
 * The datacenters an instance runs in, as a list shows them: the name of each one once (told apart by id), in the order of the first
 * node that is in it, joined by ", ", in lower case. One correlated subquery of the list's own statement.
 */
function datacenterNames(eb: ExpressionBuilder<Database, 'dbInstance'>) {
  return eb
    .selectFrom((from) =>
      from
        .selectFrom('dbInstanceNode')
        .innerJoin('datacenter', 'datacenter.id', 'dbInstanceNode.idDatacenter')
        .distinctOn('dbInstanceNode.idDatacenter')
        .select(['datacenter.name', 'dbInstanceNode.position', 'dbInstanceNode.id'])
        .whereRef('dbInstanceNode.idDbInstance', '=', 'dbInstance.id')
        .orderBy('dbInstanceNode.idDatacenter')
        .orderBy('dbInstanceNode.position')
        .orderBy('dbInstanceNode.id')
        .as('hosted')
    )
    .select((hosted) =>
      hosted.fn
        .agg<string>('string_agg', [hosted.fn('lower', ['hosted.name']), sql.lit(', ')])
        .orderBy('hosted.position')
        .orderBy('hosted.id')
        .as('names')
    )
}

/** How many nodes an instance has. One correlated subquery of the list's own statement. */
function nodeCount(eb: ExpressionBuilder<Database, 'dbInstance'>) {
  return eb
    .selectFrom('dbInstanceNode')
    .select((node) => node.fn.countAll().as('nodes'))
    .whereRef('dbInstanceNode.idDbInstance', '=', 'dbInstance.id')
}

/** Whether the instance has a node in a datacenter whose name matches a pattern. */
function datacenterMatches(eb: ExpressionBuilder<Database, 'dbInstance'>, pattern: string) {
  return eb.exists(
    eb
      .selectFrom('dbInstanceNode')
      .innerJoin('datacenter', 'datacenter.id', 'dbInstanceNode.idDatacenter')
      .select('dbInstanceNode.id')
      .whereRef('dbInstanceNode.idDbInstance', '=', 'dbInstance.id')
      .where('datacenter.name', 'ilike', pattern)
  )
}

/** Whether the instance serves the environment, alone or among others. */
function serves(eb: ExpressionBuilder<Database, 'dbInstance'>, environment: Environment) {
  return eb(eb.val(environment), '=', eb.fn.any('dbInstance.environments'))
}

/** What each column filter keeps (`FilterConditions`). `datacenter` keeps an instance with a node in any datacenter so named. */
const FILTERS: FilterConditions<Database, 'dbInstance', DbInstanceFilter> = {
  name: textFilter((eb) => eb.ref('dbInstance.name')),
  engine: equalFilter((eb) => eb.ref('dbInstance.engine')),
  topology: equalFilter((eb) => eb.ref('dbInstance.topology')),
  datacenter: containing(datacenterMatches),
  environment: (environment) => (eb) => serves(eb, environment),
  nodeCount: intFilter(nodeCount),
  createdAt: instantFilter((eb) => eb.ref('dbInstance.createdAt'))
}

/**
 * What each sortable field orders by (`SortExpressions`). `ENGINE` is alphabetical, so the enum is read as text, while `TOPOLOGY`
 * keeps the order the database enum declares. `ENVIRONMENTS` compares the lists element by element in the order of the environment
 * enum (the column is `text[]`, so it is cast).
 */
const SORTS: SortExpressions<Database, 'dbInstance', DbInstanceSortField> = {
  NAME: (eb) => eb.fn('lower', ['name']),
  ENGINE: (eb) => eb.cast(eb.ref('engine'), 'text'),
  TOPOLOGY: (eb) => eb.ref('topology'),
  DATACENTERS: datacenterNames,
  ENVIRONMENTS: (eb) => eb.cast(eb.ref('environments'), sql`qpanel.environment[]`),
  NODE_COUNT: nodeCount,
  CREATED_AT: (eb) => eb.ref('createdAt'),
  UPDATED_AT: (eb) => eb.ref('updatedAt')
}

const DEFAULT_SORT: readonly SortArg<DbInstanceSortField>[] = [{ field: 'NAME', direction: 'ASC' }]

/** What a list narrows to: each one is `undefined` when the caller names none. */
interface Filters {
  readonly pattern: string | undefined
  readonly engine: DbEngine | undefined
  readonly environment: Environment | undefined
  readonly idDatacenter: string | undefined
  readonly idDatacenterProvider: string | undefined
}

/**
 * The instances the filters and the search keep (all of them without any), still to be counted or selected. The search matches the
 * name, the version, the replica set name, the SRV host and, of any node, a host written for it and its server's name and addresses. `idDatacenter` keeps the instances that have a
 * node in that datacenter, and `idDatacenterProvider` those with a node in any datacenter of that provider. `environment` keeps every instance that serves that environment, alone or among others.
 */
function matching(db: Kysely<Database>, filters: Filters) {
  const { pattern, engine, environment, idDatacenter, idDatacenterProvider } = filters
  let instances = db.selectFrom('dbInstance')

  if (pattern !== undefined) {
    instances = instances.where((eb) =>
      eb.or([
        eb('dbInstance.name', 'ilike', pattern),
        eb('dbInstance.version', 'ilike', pattern),
        eb('dbInstance.replicaSetName', 'ilike', pattern),
        eb('dbInstance.srvHost', 'ilike', pattern),
        eb.exists(
          eb
            .selectFrom('dbInstanceNode')
            .leftJoin('dbInstanceNodeAddress', 'dbInstanceNodeAddress.idDbInstanceNode', 'dbInstanceNode.id')
            .leftJoin('server', 'server.id', 'dbInstanceNode.idServer')
            .select('dbInstanceNode.id')
            .whereRef('dbInstanceNode.idDbInstance', '=', 'dbInstance.id')
            .where((node) =>
              node.or([
                node('dbInstanceNodeAddress.host', 'ilike', pattern),
                node('server.name', 'ilike', pattern),
                node(
                  sql<string>`array_to_string(${node.ref('server.privateIpv4')} || ${node.ref('server.publicIpv4')} || ${node.ref('server.privateIpv6')} || ${node.ref('server.publicIpv6')} || ${node.ref('server.floatingIps')}, ' ')`,
                  'ilike',
                  pattern
                )
              ])
            )
        )
      ])
    )
  }

  if (engine !== undefined) instances = instances.where('dbInstance.engine', '=', engine)
  if (environment !== undefined) instances = instances.where((eb) => serves(eb, environment))

  if (idDatacenter !== undefined) {
    instances = instances.where((eb) =>
      eb.exists(
        eb
          .selectFrom('dbInstanceNode')
          .select('dbInstanceNode.id')
          .whereRef('dbInstanceNode.idDbInstance', '=', 'dbInstance.id')
          .where('dbInstanceNode.idDatacenter', '=', idDatacenter)
      )
    )
  }

  if (idDatacenterProvider !== undefined) {
    instances = instances.where((eb) =>
      eb.exists(
        eb
          .selectFrom('dbInstanceNode')
          .innerJoin('datacenter', 'datacenter.id', 'dbInstanceNode.idDatacenter')
          .select('dbInstanceNode.id')
          .whereRef('dbInstanceNode.idDbInstance', '=', 'dbInstance.id')
          .where('datacenter.idDatacenterProvider', '=', idDatacenterProvider)
      )
    )
  }

  return instances
}

/**
 * The nodes of these instances, with their datacenter's name, their server and their addresses, in the order of each instance's
 * list: one statement for the nodes, one for their addresses and one for their servers, whatever their number.
 * ⚠️ `ids` is never empty (an `in ()` is not SQL): an instance has an id, and a page with no instance never asks.
 */
async function nodesOf(db: Kysely<Database>, ids: readonly string[]): Promise<DbNodeRow[]> {
  const nodes = await db
    .selectFrom('dbInstanceNode')
    .innerJoin('datacenter', 'datacenter.id', 'dbInstanceNode.idDatacenter')
    .selectAll('dbInstanceNode')
    .select('datacenter.name as datacenterName')
    .where('dbInstanceNode.idDbInstance', 'in', ids)
    .orderBy('dbInstanceNode.position')
    .orderBy('dbInstanceNode.id')
    .execute()
  const addresses = await db
    .selectFrom('dbInstanceNodeAddress')
    .innerJoin('dbInstanceNode', 'dbInstanceNode.id', 'dbInstanceNodeAddress.idDbInstanceNode')
    .selectAll('dbInstanceNodeAddress')
    .where('dbInstanceNode.idDbInstance', 'in', ids)
    .orderBy('dbInstanceNodeAddress.position')
    .execute()
  const servers = await serversById(db, [...new Set(nodes.flatMap(({ idServer }) => (idServer === null ? [] : [idServer])))])

  return nodes.map((node) => ({
    ...node,
    server: servers.get(node.idServer),
    addresses: addresses.filter((address) => address.idDbInstanceNode === node.id)
  }))
}

/** The instance `id` as GraphQL answers it, or `NOT_FOUND`. */
export async function loadDbInstance(db: Kysely<Database>, id: string): Promise<DbInstanceView> {
  const row = orNotFound(await db.selectFrom('dbInstance').selectAll().where('id', '=', id).executeTakeFirst())

  return toDbInstance(row, await nodesOf(db, [id]))
}

/**
 * `Query.dbInstances`: a page and the number of matches, each instance with its nodes (one more statement for the whole page). Ties are
 * broken by id, so a page never shows a row of another.
 */
export async function listDbInstances(
  _parent: unknown,
  args: DbInstancesArgs,
  { db }: RequestContext
): Promise<Page<DbInstanceView>> {
  const { limit, offset } = readPaging(args)
  const searched = matching(db, {
    pattern: readSearchPattern(args.search),
    engine: args.engine ?? undefined,
    environment: args.environment ?? undefined,
    idDatacenter: ifGiven(args.idDatacenter, readReferenceId),
    idDatacenterProvider: ifGiven(args.idDatacenterProvider, readReferenceId)
  })
  const matches = narrowByFilter(searched, args.filter, FILTERS)
  const sort = readSort(args.sort, DEFAULT_SORT)

  const [rows, count] = await Promise.all([
    orderBySort(matches.selectAll(), sort, SORTS, 'id').limit(limit).offset(offset).execute(),
    matches.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()
  ])
  const total = Number(count.total)

  // A page with no instance reads no node: its answer is the empty list itself.
  if (rows.length === 0) return { items: [], total }

  const nodes = await nodesOf(
    db,
    rows.map((row) => row.id)
  )

  return {
    items: rows.map((row) =>
      toDbInstance(
        row,
        nodes.filter((node) => node.idDbInstance === row.id)
      )
    ),
    total
  }
}

/** `Query.dbInstance`. Its accounts are `DbInstance.accounts`, read only when the query asks for them. */
export async function getDbInstance(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<DbInstanceView> {
  return loadDbInstance(db, readId(args.id))
}

/** How many nodes the instance has stored. */
async function countNodes(db: Kysely<Database>, idDbInstance: string): Promise<number> {
  const row = await db
    .selectFrom('dbInstanceNode')
    .select((eb) => eb.fn.countAll<string>().as('total'))
    .where('idDbInstance', '=', idDbInstance)
    .executeTakeFirstOrThrow()

  return Number(row.total)
}

/** A node with the datacenter of its server, ready to be written. */
type PlacedNode = DbNodeValues & { readonly idDatacenter: string }

/**
 * Each node with its server's datacenter. `BAD_USER_INPUT` for a server that does not exist, and for a node that would listen on
 * the default address of a server that has none.
 */
async function placeNodes(db: Kysely<Database>, nodes: readonly DbNodeValues[]): Promise<PlacedNode[]> {
  const servers = await serversById(db, [...new Set(nodes.map((node) => node.idServer))])

  return nodes.map((node) => {
    const server = orBadReference(servers.get(node.idServer))
    const usesDefault = node.addresses.length === 0 || node.addresses.some(({ host }) => host === null)

    if (usesDefault && defaultServerAddress(server) === null) throw new AppError('BAD_USER_INPUT')

    return { ...node, idDatacenter: server.idDatacenter }
  })
}

/** Writes `nodes` as the instance's whole list, each with its addresses: `position` is the index, in both. */
async function insertNodes(db: Kysely<Database>, idDbInstance: string, nodes: readonly PlacedNode[]): Promise<void> {
  const rows = await db
    .insertInto('dbInstanceNode')
    .values(
      nodes.map(({ idServer, nodeRole, idDatacenter }, position) => ({
        idServer,
        nodeRole,
        idDatacenter,
        idDbInstance,
        position
      }))
    )
    .returning(['id', 'position'])
    .execute()
  const addresses = rows.flatMap((row) =>
    nodes
      .filter((_node, position) => position === row.position)
      .flatMap((node) => node.addresses.map((address, position) => ({ ...address, idDbInstanceNode: row.id, position })))
  )

  if (addresses.length > 0) await db.insertInto('dbInstanceNodeAddress').values(addresses).execute()
}

/**
 * `Mutation.createDbInstance`: the instance and its nodes in one transaction. A taken name is the database's unique violation,
 * `CONFLICT`. Every server a node names must exist (`BAD_USER_INPUT`, see `placeNodes`).
 */
export async function createDbInstance(
  _parent: unknown,
  args: { input: DbInstanceCreateInput },
  { db }: RequestContext
): Promise<DbInstanceView> {
  const { values, nodes } = readDbInstanceCreate(args.input)
  const id = await db.transaction().execute(async (trx) => {
    const placed = await placeNodes(trx, nodes)
    const row = await trx.insertInto('dbInstance').values(values).returning('id').executeTakeFirstOrThrow()

    await insertNodes(trx, row.id, placed)

    return row.id
  })

  return loadDbInstance(db, id)
}

/**
 * `Mutation.updateDbInstance`: sets what the input names, in one transaction. The rules that join several fields (the topology the
 * engine has, the replica set name that only a MongoDB replica set or a Redis Sentinel setup carries, the SRV host that only
 * MongoDB has, the single node of a standalone instance) are applied to the instance as it would be after the update. `nodes`,
 * when named, replaces the whole list. `updated_at` is always set (see `updateRegistrar`).
 *
 * ⚠️ **The row is read `FOR UPDATE`**: the rules are judged against what was read, so two updates that run together (one changes the
 * topology, the other the replica set name) must not each judge against the old row and write a pair the rules refuse.
 */
export async function updateDbInstance(
  _parent: unknown,
  args: { id: string; input: DbInstanceUpdateInput },
  { db }: RequestContext
): Promise<DbInstanceView> {
  const id = readId(args.id)
  const { values, nodes } = readDbInstanceUpdate(args.input)

  await db.transaction().execute(async (trx) => {
    const current = orNotFound(
      await trx
        .selectFrom('dbInstance')
        .select(['engine', 'topology', 'replicaSetName', 'srvHost'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst()
    )

    const topology = values.topology ?? current.topology

    assertCoherent({
      engine: current.engine,
      topology,
      replicaSetName: values.replicaSetName === undefined ? current.replicaSetName : values.replicaSetName,
      srvHost: values.srvHost === undefined ? current.srvHost : values.srvHost
    })

    // Only a standalone instance bounds its nodes: the stored ones are counted for it alone, when the call does not replace them.
    // Every update of this row waits on the lock above, so the count is the one the last of them left.
    if (topology === 'standalone') assertNodeCount(topology, nodes?.length ?? (await countNodes(trx, id)))

    if (nodes !== undefined) {
      const placed = await placeNodes(trx, nodes)

      await trx.deleteFrom('dbInstanceNode').where('idDbInstance', '=', id).execute()
      await insertNodes(trx, id, placed)
    }

    await trx
      .updateTable('dbInstance')
      .set({ ...values, updatedAt: sql`now()` })
      .where('id', '=', id)
      .execute()
  })

  return loadDbInstance(db, id)
}

/**
 * `Mutation.deleteDbInstance`: its nodes and its management accounts go with it (`ON DELETE CASCADE`), and each account's secret
 * with the account. An instance that an application database still uses is the restrict violation: `CONFLICT`.
 */
export async function deleteDbInstance(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('dbInstance').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Query: { dbInstances: listDbInstances, dbInstance: getDbInstance },
  Mutation: { createDbInstance, updateDbInstance, deleteDbInstance }
}
