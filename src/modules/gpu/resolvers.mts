import type { Database } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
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
import { type GpuInput, readGpuName } from './input.mts'
import { type GpuView, toGpu } from './model.mts'

export type GpuSortField = 'NAME' | 'CREATED_AT' | 'UPDATED_AT'

export interface GpusArgs extends PagingArgs {
  readonly search?: string | null
  readonly sort?: readonly SortArg<GpuSortField>[] | null
}

/** What each sortable field orders by (`SortExpressions`). */
const SORTS: SortExpressions<Database, 'gpu', GpuSortField> = {
  NAME: (eb) => eb.fn('lower', ['name']),
  CREATED_AT: (eb) => eb.ref('createdAt'),
  UPDATED_AT: (eb) => eb.ref('updatedAt')
}

const DEFAULT_SORT: readonly SortArg<GpuSortField>[] = [{ field: 'NAME', direction: 'ASC' }]

/** The models the search matches (all of them without one), still to be counted or selected. */
function matching(db: Kysely<Database>, pattern: string | undefined) {
  const gpus = db.selectFrom('gpu')

  return pattern === undefined ? gpus : gpus.where('name', 'ilike', pattern)
}

/** `Query.gpus`: a page and the number of matches. Ties are broken by id. */
export async function listGpus(_parent: unknown, args: GpusArgs, { db }: RequestContext): Promise<Page<GpuView>> {
  const { limit, offset } = readPaging(args)
  const matches = matching(db, readSearchPattern(args.search))
  const sort = readSort(args.sort, DEFAULT_SORT)

  const [rows, count] = await Promise.all([
    orderBySort(matches.selectAll(), sort, SORTS, 'id').limit(limit).offset(offset).execute(),
    matches.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()
  ])

  return { items: rows.map(toGpu), total: Number(count.total) }
}

/** `Mutation.createGpu`. A taken name is the database's unique violation, which classifies as `CONFLICT`. */
export async function createGpu(_parent: unknown, args: { input: GpuInput }, { db }: RequestContext): Promise<GpuView> {
  const row = await db
    .insertInto('gpu')
    .values({ name: readGpuName(args.input.name) })
    .returningAll()
    .executeTakeFirstOrThrow()

  return toGpu(row)
}

/** `Mutation.updateGpu`: renames the model. `updated_at` is always set (see `updateRegistrar`). */
export async function updateGpu(
  _parent: unknown,
  args: { id: string; input: GpuInput },
  { db }: RequestContext
): Promise<GpuView> {
  const id = readId(args.id)
  const name = readGpuName(args.input.name)
  const row = await db
    .updateTable('gpu')
    .set({ name, updatedAt: sql`now()` })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst()

  return toGpu(orNotFound(row))
}

/** `Mutation.deleteGpu`. A model a server still has is the database's restrict violation: `CONFLICT`. */
export async function deleteGpu(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('gpu').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Query: { gpus: listGpus },
  Mutation: { createGpu, updateGpu, deleteGpu }
}
