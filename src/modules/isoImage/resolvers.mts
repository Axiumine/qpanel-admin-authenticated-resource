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
import { type IsoImageCreateInput, type IsoImageUpdateInput, readIsoImageCreate, readIsoImageUpdate } from './input.mts'
import { type IsoImageView, toIsoImage } from './model.mts'

export type IsoImageSortField = 'NAME' | 'CREATED_AT' | 'UPDATED_AT'

export interface IsoImagesArgs extends PagingArgs {
  readonly search?: string | null
  readonly sort?: readonly SortArg<IsoImageSortField>[] | null
}

/** What each sortable field orders by (`SortExpressions`). */
const SORTS: SortExpressions<Database, 'isoImage', IsoImageSortField> = {
  NAME: (eb) => eb.fn('lower', ['name']),
  CREATED_AT: (eb) => eb.ref('createdAt'),
  UPDATED_AT: (eb) => eb.ref('updatedAt')
}

const DEFAULT_SORT: readonly SortArg<IsoImageSortField>[] = [{ field: 'NAME', direction: 'ASC' }]

/** The images the search matches (all of them without one), still to be counted or selected. */
function matching(db: Kysely<Database>, pattern: string | undefined) {
  const images = db.selectFrom('isoImage')

  return pattern === undefined ? images : images.where('name', 'ilike', pattern)
}

/** `Query.isoImages`: a page and the number of matches. Ties are broken by id. */
export async function listIsoImages(_parent: unknown, args: IsoImagesArgs, { db }: RequestContext): Promise<Page<IsoImageView>> {
  const { limit, offset } = readPaging(args)
  const matches = matching(db, readSearchPattern(args.search))
  const sort = readSort(args.sort, DEFAULT_SORT)

  const [rows, count] = await Promise.all([
    orderBySort(matches.selectAll(), sort, SORTS, 'id').limit(limit).offset(offset).execute(),
    matches.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()
  ])

  return { items: rows.map(toIsoImage), total: Number(count.total) }
}

/** `Query.isoImage`. */
export async function getIsoImage(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<IsoImageView> {
  const id = readId(args.id)
  const row = await db.selectFrom('isoImage').selectAll().where('id', '=', id).executeTakeFirst()

  return toIsoImage(orNotFound(row))
}

/** `Mutation.createIsoImage`. A taken name is the database's unique violation, which classifies as `CONFLICT`. */
export async function createIsoImage(
  _parent: unknown,
  args: { input: IsoImageCreateInput },
  { db }: RequestContext
): Promise<IsoImageView> {
  const row = await db.insertInto('isoImage').values(readIsoImageCreate(args.input)).returningAll().executeTakeFirstOrThrow()

  return toIsoImage(row)
}

/** `Mutation.updateIsoImage`: sets what the input names. `updated_at` is always set (see `updateRegistrar`). */
export async function updateIsoImage(
  _parent: unknown,
  args: { id: string; input: IsoImageUpdateInput },
  { db }: RequestContext
): Promise<IsoImageView> {
  const id = readId(args.id)
  const values = readIsoImageUpdate(args.input)
  const row = await db
    .updateTable('isoImage')
    .set({ ...values, updatedAt: sql`now()` })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst()

  return toIsoImage(orNotFound(row))
}

/** `Mutation.deleteIsoImage`. An image a server still names is the database's restrict violation: `CONFLICT`. */
export async function deleteIsoImage(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('isoImage').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Query: { isoImages: listIsoImages, isoImage: getIsoImage },
  Mutation: { createIsoImage, updateIsoImage, deleteIsoImage }
}
