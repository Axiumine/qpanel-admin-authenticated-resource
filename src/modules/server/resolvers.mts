import type { Database } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId, readReferenceId } from '../../input/id.mts'
import { ifGiven } from '../../input/text.mts'
import {
  orderBySort,
  type Page,
  type PagingArgs,
  readPaging,
  readSearchPattern,
  readSort,
  type SortArg,
  type SortExpressions
} from '../../lists/lists.mts'
import {
  disksOfServer,
  insertDisks,
  insertRaidGroups,
  isoImageOfServer,
  nextRenewalOfServer,
  raidGroupsOfServer,
  readDisks,
  readRaidGroups,
  replaceDisks,
  replaceRaidGroups,
  requireIsoImage
} from './hardware.mts'
import { readServerCreate, readServerUpdate, type ServerCreateInput, type ServerUpdateInput } from './input.mts'
import { type ServerView, toServer } from './model.mts'
import { serverRows, serversWithDatacenter } from './query.mts'

export type ServerSortField = 'NAME' | 'DATACENTER_NAME' | 'CREATED_AT' | 'UPDATED_AT'

export interface ServersArgs extends PagingArgs {
  readonly idDatacenter?: string | null
  readonly idDatacenterProvider?: string | null
  readonly search?: string | null
  readonly sort?: readonly SortArg<ServerSortField>[] | null
}

/** What each sortable field orders by (`SortExpressions`). */
const SORTS: SortExpressions<Database, 'server' | 'datacenter', ServerSortField> = {
  NAME: (eb) => eb.fn('lower', ['server.name']),
  DATACENTER_NAME: (eb) => eb.fn('lower', ['datacenter.name']),
  CREATED_AT: (eb) => eb.ref('server.createdAt'),
  UPDATED_AT: (eb) => eb.ref('server.updatedAt')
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
  const disks = readDisks(args.input.disks ?? null)
  const raidGroups = readRaidGroups(args.input.raidGroups ?? null)
  const datacenter = orNotFound(
    await db.selectFrom('datacenter').select('name').where('id', '=', idDatacenter).executeTakeFirst()
  )
  await requireIsoImage(db, values.idIsoImage)

  const insert = async (executor: Kysely<Database>) => {
    const created = await executor
      .insertInto('server')
      .values({ ...values, idDatacenter })
      .returningAll()
      .executeTakeFirstOrThrow()

    await insertDisks(executor, created.id, disks)
    await insertRaidGroups(executor, created.id, raidGroups)

    return created
  }
  // A server and its disks are written together; alone, the server is one statement and needs no transaction.
  const alone = disks.length === 0 && raidGroups.length === 0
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

  const disks = args.input.disks === undefined ? undefined : readDisks(args.input.disks)
  const raidGroups = args.input.raidGroups === undefined ? undefined : readRaidGroups(args.input.raidGroups)

  await requireIsoImage(db, values.idIsoImage)

  const write = async (executor: Kysely<Database>) => {
    orNotFound(
      await executor
        .updateTable('server')
        .set({ ...values, updatedAt: sql`now()` })
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst()
    )

    // After the update, which locks the server's row: two writes of its disks take turns.
    if (disks !== undefined) await replaceDisks(executor, id, disks)
    if (raidGroups !== undefined) await replaceRaidGroups(executor, id, raidGroups)
  }

  if (disks === undefined && raidGroups === undefined) await write(db)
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
    isoImage: isoImageOfServer,
    nextRenewalOn: nextRenewalOfServer
  }
}
