import type { Database } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orNotFound, readId } from '../../input/id.mts'
import {
  type DayRangeArg,
  type FilterConditions,
  instantFilter,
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
import { readRegistrarCreate, readRegistrarUpdate, type RegistrarCreateInput, type RegistrarUpdateInput } from './input.mts'
import { type RegistrarView, toRegistrar } from './model.mts'

export type RegistrarSortField = 'NAME' | 'WEBSITE_URL' | 'CREATED_AT' | 'UPDATED_AT'

export interface RegistrarFilter {
  readonly name?: string | null
  readonly websiteUrl?: string | null
  readonly createdAt?: DayRangeArg | null
}

export interface RegistrarsArgs extends PagingArgs {
  readonly search?: string | null
  readonly filter?: RegistrarFilter | null
  readonly sort?: readonly SortArg<RegistrarSortField>[] | null
}

/** What each sortable field orders by (`SortExpressions`). */
const SORTS: SortExpressions<Database, 'registrar', RegistrarSortField> = {
  NAME: (eb) => eb.fn('lower', ['name']),
  WEBSITE_URL: (eb) => eb.fn('lower', ['websiteUrl']),
  CREATED_AT: (eb) => eb.ref('createdAt'),
  UPDATED_AT: (eb) => eb.ref('updatedAt')
}

/** What each column filter keeps (`FilterConditions`). */
const FILTERS: FilterConditions<Database, 'registrar', RegistrarFilter> = {
  name: textFilter((eb) => eb.ref('name')),
  websiteUrl: textFilter((eb) => eb.ref('websiteUrl')),
  createdAt: instantFilter((eb) => eb.ref('createdAt'))
}

const DEFAULT_SORT: readonly SortArg<RegistrarSortField>[] = [{ field: 'NAME', direction: 'ASC' }]

/** The registrars the search matches (all of them without one), still to be counted or selected. */
function matching(db: Kysely<Database>, pattern: string | undefined) {
  const registrars = db.selectFrom('registrar')

  return pattern === undefined
    ? registrars
    : registrars.where((eb) => eb.or([eb('name', 'ilike', pattern), eb('websiteUrl', 'ilike', pattern)]))
}

/** `Query.registrars`: a page and the number of matches. Ties are broken by id, so a page never shows a row of another. */
export async function listRegistrars(
  _parent: unknown,
  args: RegistrarsArgs,
  { db }: RequestContext
): Promise<Page<RegistrarView>> {
  const { limit, offset } = readPaging(args)
  const matches = narrowByFilter(matching(db, readSearchPattern(args.search)), args.filter, FILTERS)
  const sort = readSort(args.sort, DEFAULT_SORT)

  const [rows, count] = await Promise.all([
    orderBySort(matches.selectAll(), sort, SORTS, 'id').limit(limit).offset(offset).execute(),
    matches.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()
  ])

  return { items: rows.map(toRegistrar), total: Number(count.total) }
}

/** `Query.registrar`. */
export async function getRegistrar(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<RegistrarView> {
  const id = readId(args.id)
  const row = await db.selectFrom('registrar').selectAll().where('id', '=', id).executeTakeFirst()

  return toRegistrar(orNotFound(row))
}

/** `Mutation.createRegistrar`. A taken name is the database's unique violation, which classifies as `CONFLICT`. */
export async function createRegistrar(
  _parent: unknown,
  args: { input: RegistrarCreateInput },
  { db }: RequestContext
): Promise<RegistrarView> {
  const row = await db.insertInto('registrar').values(readRegistrarCreate(args.input)).returningAll().executeTakeFirstOrThrow()

  return toRegistrar(row)
}

/**
 * `Mutation.updateRegistrar`: sets what the input names. `updated_at` is always set, which is also what keeps the statement valid
 * for an input that names nothing (the table's trigger would set it anyway).
 */
export async function updateRegistrar(
  _parent: unknown,
  args: { id: string; input: RegistrarUpdateInput },
  { db }: RequestContext
): Promise<RegistrarView> {
  const id = readId(args.id)
  const values = readRegistrarUpdate(args.input)
  const row = await db
    .updateTable('registrar')
    .set({ ...values, updatedAt: sql`now()` })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirst()

  return toRegistrar(orNotFound(row))
}

/** `Mutation.deleteRegistrar`. A registrar a domain still names is the database's restrict violation: `CONFLICT`. */
export async function deleteRegistrar(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('registrar').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Query: { registrars: listRegistrars, registrar: getRegistrar },
  Mutation: { createRegistrar, updateRegistrar, deleteRegistrar }
}
