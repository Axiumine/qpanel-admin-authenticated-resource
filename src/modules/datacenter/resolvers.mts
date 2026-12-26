import type { Database } from '@axiumine/qpanel-common/db/schema'
import { type Kysely, sql } from 'kysely'

import type { RequestContext } from '../../context.mts'
import { orBadReference, orNotFound, readId } from '../../input/id.mts'
import {
  containing,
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
import { type DatacenterCreateInput, type DatacenterUpdateInput, readDatacenterCreate, readDatacenterUpdate } from './input.mts'
import {
  getDatacenterDetailMapView,
  getDatacenterMap,
  saveDatacenterDetailMapView,
  saveDatacenterMapView,
  searchGeoRegions
} from './map.mts'
import { type DatacenterView, toDatacenter } from './model.mts'
import { providerMatches, providerName, providerSort } from './query.mts'

export type DatacenterSortField = 'NAME' | 'PROVIDER' | 'REGION' | 'GEO_REGION' | 'CREATED_AT' | 'UPDATED_AT'

export interface DatacenterFilter {
  readonly name?: string | null
  readonly providerName?: string | null
  readonly region?: string | null
  readonly geoRegion?: string | null
  readonly createdAt?: DayRangeArg | null
}

export interface DatacentersArgs extends PagingArgs {
  readonly search?: string | null
  readonly filter?: DatacenterFilter | null
  readonly sort?: readonly SortArg<DatacenterSortField>[] | null
}

/** What each sortable field orders by (`SortExpressions`). */
const SORTS: SortExpressions<Database, 'datacenter', DatacenterSortField> = {
  NAME: (eb) => eb.fn('lower', ['name']),
  PROVIDER: providerSort,
  REGION: (eb) => eb.fn('lower', ['region']),
  GEO_REGION: (eb) => eb.fn('lower', ['geoRegion']),
  CREATED_AT: (eb) => eb.ref('createdAt'),
  UPDATED_AT: (eb) => eb.ref('updatedAt')
}

/** What each column filter keeps (`FilterConditions`). */
const FILTERS: FilterConditions<Database, 'datacenter', DatacenterFilter> = {
  name: textFilter((eb) => eb.ref('name')),
  providerName: containing(providerMatches),
  region: textFilter((eb) => eb.ref('region')),
  geoRegion: textFilter((eb) => eb.ref('geoRegion')),
  createdAt: instantFilter((eb) => eb.ref('createdAt'))
}

const DEFAULT_SORT: readonly SortArg<DatacenterSortField>[] = [{ field: 'NAME', direction: 'ASC' }]

/** The datacenters the search matches (all of them without one), still to be counted or selected. */
function matching(db: Kysely<Database>, pattern: string | undefined) {
  const datacenters = db.selectFrom('datacenter')

  return pattern === undefined
    ? datacenters
    : datacenters.where((eb) =>
        eb.or([
          eb('name', 'ilike', pattern),
          providerMatches(eb, pattern),
          eb('region', 'ilike', pattern),
          eb('geoRegion', 'ilike', pattern)
        ])
      )
}

/** `Query.datacenters`: a page and the number of matches. Ties are broken by id, so a page never shows a row of another. */
export async function listDatacenters(
  _parent: unknown,
  args: DatacentersArgs,
  { db }: RequestContext
): Promise<Page<DatacenterView>> {
  const { limit, offset } = readPaging(args)
  const matches = narrowByFilter(matching(db, readSearchPattern(args.search)), args.filter, FILTERS)
  const sort = readSort(args.sort, DEFAULT_SORT)

  const [rows, count] = await Promise.all([
    orderBySort(matches.selectAll().select(providerName), sort, SORTS, 'id').limit(limit).offset(offset).execute(),
    matches.select((eb) => eb.fn.countAll<string>().as('total')).executeTakeFirstOrThrow()
  ])

  return { items: rows.map(toDatacenter), total: Number(count.total) }
}

/** `Query.datacenter`. */
export async function getDatacenter(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<DatacenterView> {
  const id = readId(args.id)
  const row = await db.selectFrom('datacenter').selectAll().select(providerName).where('id', '=', id).executeTakeFirst()

  return toDatacenter(orNotFound(row))
}

/** `BAD_USER_INPUT` unless the provider exists, or none is named: a datacenter cannot name one that is not there. */
async function requireProvider(db: Kysely<Database>, id: string | null | undefined): Promise<void> {
  if (id === null || id === undefined) return

  orBadReference(await db.selectFrom('datacenterProvider').select('id').where('id', '=', id).executeTakeFirst())
}

/**
 * `Mutation.createDatacenter`. The provider, when one is named, must exist. A taken name is the database's unique violation, which
 * classifies as `CONFLICT`.
 */
export async function createDatacenter(
  _parent: unknown,
  args: { input: DatacenterCreateInput },
  { db }: RequestContext
): Promise<DatacenterView> {
  const values = readDatacenterCreate(args.input)

  await requireProvider(db, values.idDatacenterProvider)

  const row = await db.insertInto('datacenter').values(values).returningAll().returning(providerName).executeTakeFirstOrThrow()

  return toDatacenter(row)
}

/** `Mutation.updateDatacenter`: sets what the input names. A named provider must exist. `updated_at` is always set (see `updateRegistrar`). */
export async function updateDatacenter(
  _parent: unknown,
  args: { id: string; input: DatacenterUpdateInput },
  { db }: RequestContext
): Promise<DatacenterView> {
  const id = readId(args.id)
  const values = readDatacenterUpdate(args.input)

  await requireProvider(db, values.idDatacenterProvider)

  const row = await db
    .updateTable('datacenter')
    .set({ ...values, updatedAt: sql`now()` })
    .where('id', '=', id)
    .returningAll()
    .returning(providerName)
    .executeTakeFirst()

  return toDatacenter(orNotFound(row))
}

/** `Mutation.deleteDatacenter`. A datacenter a node or a server still names is the database's restrict violation: `CONFLICT`. */
export async function deleteDatacenter(_parent: unknown, args: { id: string }, { db }: RequestContext): Promise<boolean> {
  const id = readId(args.id)

  orNotFound(await db.deleteFrom('datacenter').where('id', '=', id).returning('id').executeTakeFirst())

  return true
}

export const resolvers = {
  Query: {
    datacenters: listDatacenters,
    datacenter: getDatacenter,
    datacenterMap: getDatacenterMap,
    geoRegionSearch: searchGeoRegions
  },
  Mutation: { createDatacenter, updateDatacenter, deleteDatacenter, saveDatacenterMapView, saveDatacenterDetailMapView },
  Datacenter: { mapView: getDatacenterDetailMapView }
}
