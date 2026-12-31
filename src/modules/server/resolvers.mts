import type { Database } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, type RawBuilder, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId, readReferenceId } from '../../input/id.mts'
import { ifGiven } from '../../input/text.mts'
import {
  containing,
  type DayRangeArg,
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
import {
  disksOfServer,
  gpusOfServer,
  insertDisks,
  insertGpus,
  insertNetworkCards,
  insertRaidGroups,
  isoImageOfServer,
  networkCardsOfServer,
  nextRenewalOfServer,
  raidGroupsOfServer,
  readDisks,
  readGpus,
  readNetworkCards,
  readRaidGroups,
  replaceDisks,
  replaceGpus,
  replaceNetworkCards,
  replaceRaidGroups,
  requireGpus,
  requireIsoImage
} from './hardware.mts'
import { readCreatedOn, readServerCreate, readServerUpdate, type ServerCreateInput, type ServerUpdateInput } from './input.mts'
import { type ServerView, toServer } from './model.mts'
import { diskTotalGb, isoImageMatches, isoImageSort, serverRows, serversWithDatacenter } from './query.mts'
import { insertReverseDns, readReverseDns, replaceReverseDns, requireHeld, reverseDnsOfServer } from './reverseDns.mts'

export type ServerSortField =
  'NAME' | 'DATACENTER_NAME' | 'ISO_IMAGE' | 'CPU_COUNT' | 'RAM_GB' | 'DISK_GB' | 'CREATED_AT' | 'UPDATED_AT'

export interface ServerFilter {
  readonly name?: string | null
  readonly datacenterName?: string | null
  readonly isoImage?: string | null
  readonly cpuCount?: IntRangeArg | null
  readonly ramGb?: IntRangeArg | null
  readonly diskGb?: IntRangeArg | null
  readonly createdAt?: DayRangeArg | null
}

export interface ServersArgs extends PagingArgs {
  readonly idDatacenter?: string | null
  readonly idDatacenterProvider?: string | null
  readonly search?: string | null
  readonly filter?: ServerFilter | null
  readonly sort?: readonly SortArg<ServerSortField>[] | null
}

/** What each sortable field orders by (`SortExpressions`). */
const SORTS: SortExpressions<Database, 'server' | 'datacenter', ServerSortField> = {
  NAME: (eb) => eb.fn('lower', ['server.name']),
  DATACENTER_NAME: (eb) => eb.fn('lower', ['datacenter.name']),
  ISO_IMAGE: isoImageSort,
  CPU_COUNT: (eb) => eb.ref('server.cpuCount'),
  RAM_GB: (eb) => eb.ref('server.ramGb'),
  DISK_GB: diskTotalGb,
  CREATED_AT: (eb) => eb.ref('server.createdAt'),
  UPDATED_AT: (eb) => eb.ref('server.updatedAt')
}

/**
 * What each column filter keeps (`FilterConditions`). `name` matches what the Name column shows, the name and the notes under it;
 * `diskGb` is what all the disks of a server hold together.
 */
const FILTERS: FilterConditions<Database, 'server' | 'datacenter', ServerFilter> = {
  name: textFilter(
    (eb) => eb.ref('server.name'),
    (eb) => eb.ref('server.notes')
  ),
  datacenterName: textFilter((eb) => eb.ref('datacenter.name')),
  isoImage: containing(isoImageMatches),
  cpuCount: intFilter((eb) => eb.ref('server.cpuCount')),
  ramGb: intFilter((eb) => eb.ref('server.ramGb')),
  diskGb: intFilter(diskTotalGb),
  createdAt: instantFilter((eb) => eb.ref('server.createdAt'))
}

/** By datacenter, then by name: the order of a picker, and by name alone for one datacenter's servers. */
const DEFAULT_SORT: readonly SortArg<ServerSortField>[] = [
  { field: 'DATACENTER_NAME', direction: 'ASC' },
  { field: 'NAME', direction: 'ASC' }
]

/** The server `id` as GraphQL answers it, or `NOT_FOUND`. */
async function loadServer(db: Kysely<Database>, id: string): Promise<ServerView> {
  const row = await serverRows(serversWithDatacenter(db)).where('server.id', '=', id).executeTakeFirst()

  return toServer(orNotFound(row))
}

/**
 * `Query.servers`: a page and the number of matches, of one datacenter, of the datacenters of one provider, or of all of them. The
 * search matches the server's name and its datacenter's. Ties are broken by id.
 */
export async function listServers(_parent: unknown, args: ServersArgs, { db }: RequestContext): Promise<Page<ServerView>> {
  const { limit, offset } = readPaging(args)
  const pattern = readSearchPattern(args.search)
  const idDatacenter = ifGiven(args.idDatacenter, readReferenceId)
  const idDatacenterProvider = ifGiven(args.idDatacenterProvider, readReferenceId)
  const sort = readSort(args.sort, DEFAULT_SORT)

  let matches = serversWithDatacenter(db)

  if (idDatacenter !== undefined) matches = matches.where('server.idDatacenter', '=', idDatacenter)
  if (idDatacenterProvider !== undefined) matches = matches.where('datacenter.idDatacenterProvider', '=', idDatacenterProvider)
  if (pattern !== undefined)
    matches = matches.where((eb) => eb.or([eb('server.name', 'ilike', pattern), eb('datacenter.name', 'ilike', pattern)]))
  matches = narrowByFilter(matches, args.filter, FILTERS)

  const [rows, count] = await Promise.all([
    orderBySort(serverRows(matches), sort, SORTS, 'server.id').limit(limit).offset(offset).execute(),
    matches.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()
  ])

  return { items: rows.map(toServer), total: Number(count.total) }
}

/** `Query.server`. */
export async function getServer(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<ServerView> {
  return await loadServer(db, readId(args.id))
}

/** `instant` moved to the UTC day `day`. Its time of day stays, so a server given the day it already has is not changed. */
const onDay = (day: string, instant: RawBuilder<unknown>) =>
  sql<Date>`(${day}::date + (${instant} at time zone 'UTC')::time) at time zone 'UTC'`

/**
 * `Mutation.createServer`. The datacenter must exist (`NOT_FOUND`: it is the parent). A name already used in the datacenter, in any
 * case, is the unique violation: `CONFLICT`.
 */
export async function createServer(
  _parent: unknown,
  args: { input: ServerCreateInput },
  { db }: RequestContext
): Promise<ServerView> {
  const idDatacenter = readId(args.input.idDatacenter)
  const values = readServerCreate(args.input)
  const createdOn = readCreatedOn(args.input.createdOn)
  const disks = readDisks(args.input.disks ?? null)
  const raidGroups = readRaidGroups(args.input.raidGroups ?? null)
  const gpus = readGpus(args.input.gpus ?? null)
  const networkCards = readNetworkCards(args.input.networkCards ?? null)
  const reverseDns = readReverseDns(args.input.publicReverseDns ?? null)
  requireHeld(reverseDns, values.publicIpv4, values.publicIpv6)
  const datacenter = orNotFound(
    await db.selectFrom('datacenter').select('name').where('id', '=', idDatacenter).executeTakeFirst()
  )
  await requireIsoImage(db, values.idIsoImage)
  await requireGpus(db, gpus)

  const insert = async (executor: Kysely<Database>) => {
    const created = await executor
      .insertInto('server')
      .values({ ...values, idDatacenter, ...(createdOn !== undefined && { createdAt: onDay(createdOn, sql`now()`) }) })
      .returningAll()
      .executeTakeFirstOrThrow()

    await insertDisks(executor, created.id, disks)
    await insertRaidGroups(executor, created.id, raidGroups)
    await insertGpus(executor, created.id, gpus)
    await insertNetworkCards(executor, created.id, networkCards)
    await insertReverseDns(executor, created.id, reverseDns)

    return created
  }
  // A server and its rows (disks, RAID groups, GPUs, network cards, reverse DNS names) are written together; alone, it is one
  // statement with no transaction.
  const alone = [disks, raidGroups, gpus, networkCards, reverseDns].every((rows) => rows.length === 0)
  const row = alone ? await insert(db) : await db.transaction().execute(insert)

  return toServer({ ...row, datacenterName: datacenter.name })
}

/** `Mutation.updateServer`: sets what the input names. `updated_at` is always set (see `updateRegistrar`). */
export async function updateServer(
  _parent: unknown,
  args: { id: string; input: ServerUpdateInput },
  { db }: RequestContext
): Promise<ServerView> {
  const id = readId(args.id)
  const values = readServerUpdate(args.input)
  const createdOn = readCreatedOn(args.input.createdOn)

  const disks = args.input.disks === undefined ? undefined : readDisks(args.input.disks)
  const raidGroups = args.input.raidGroups === undefined ? undefined : readRaidGroups(args.input.raidGroups)
  const gpus = args.input.gpus === undefined ? undefined : readGpus(args.input.gpus)
  const networkCards = args.input.networkCards === undefined ? undefined : readNetworkCards(args.input.networkCards)
  const reverseDns = args.input.publicReverseDns === undefined ? undefined : readReverseDns(args.input.publicReverseDns)

  await requireIsoImage(db, values.idIsoImage)
  await requireGpus(db, gpus ?? [])

  const write = async (executor: Kysely<Database>) => {
    orNotFound(
      await executor
        .updateTable('server')
        .set({
          ...values,
          ...(createdOn !== undefined && { createdAt: onDay(createdOn, sql.ref('createdAt')) }),
          updatedAt: sql`now()`
        })
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst()
    )

    // After the update, which locks the server's row: two writes of its rows take turns, and the names are checked against
    // the public lists as they now are.
    if (disks !== undefined) await replaceDisks(executor, id, disks)
    if (raidGroups !== undefined) await replaceRaidGroups(executor, id, raidGroups)
    if (gpus !== undefined) await replaceGpus(executor, id, gpus)
    if (networkCards !== undefined) await replaceNetworkCards(executor, id, networkCards)
    if (reverseDns !== undefined) await replaceReverseDns(executor, id, reverseDns)
  }

  if ([disks, raidGroups, gpus, networkCards, reverseDns].every((rows) => rows === undefined)) await write(db)
  else await db.transaction().execute(write)

  return await loadServer(db, id)
}

/**
 * `Mutation.deleteServer`. A server a service still runs on, or with an SSH user another server jumps through, is the database's
 * restrict violation: `CONFLICT`. Its SSH endpoint, users and keys are deleted with it, and their secrets (the migration's
 * cascades and triggers).
 */
export async function deleteServer(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('server').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Query: { servers: listServers, server: getServer },
  Mutation: { createServer, updateServer, deleteServer },
  Server: {
    disks: disksOfServer,
    raidGroups: raidGroupsOfServer,
    gpus: gpusOfServer,
    networkCards: networkCardsOfServer,
    isoImage: isoImageOfServer,
    nextRenewalOn: nextRenewalOfServer,
    publicReverseDns: reverseDnsOfServer
  }
}
