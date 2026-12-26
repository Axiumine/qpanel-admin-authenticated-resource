import { ADMIN_ID } from '@axiumine/qpanel-common/db/schema'
import { assertUnderRateLimit, RATE_LIMITS } from '@axiumine/qpanel-common/session/rateLimit'

import type { RequestContext } from '../../context.mts'
import { AppError } from '../../errors/appError.mts'
import { orNotFound, readId } from '../../input/id.mts'
import { readRequiredText } from '../../input/text.mts'
import { GEO_SEARCH_MAX, type MapViewInput, readMapView } from './input.mts'
import { type GeoRegionView, toGeoRegion } from './model.mts'
import { providerColor, providerName } from './query.mts'

/** The key of the admin's one view: `admin.id`, which `ADMIN_ID` names as text. */
const MAP_VIEW_ADMIN = Number(ADMIN_ID)

/** The identity every place search is counted under: OpenStreetMap's limit is for the whole panel, not for each login. */
export const GEO_SEARCH_IDENTITY = 'openstreetmap'

/** A datacenter as the map shows it. */
export interface DatacenterLocationView {
  readonly id: string
  readonly name: string
  readonly idDatacenterProvider: string | null
  readonly providerName: string | null
  readonly providerColor: string | null
  readonly geoRegion: GeoRegionView
  readonly servers: readonly string[]
}

export interface DatacenterMapAnswer {
  readonly view: MapViewInput | null
  readonly locations: readonly DatacenterLocationView[]
}

/** `Query.datacenterMap`: every datacenter with a GEO Region, the names of its servers, and the view the map was left at. */
export async function getDatacenterMap(_parent: unknown, _args: unknown, { db }: RequestContext): Promise<DatacenterMapAnswer> {
  const [view, datacenters, servers] = await Promise.all([
    db
      .selectFrom('datacenterMapView')
      .select(['latitude', 'longitude', 'zoom'])
      .where('idAdmin', '=', MAP_VIEW_ADMIN)
      .executeTakeFirst(),
    db
      .selectFrom('datacenter')
      .selectAll()
      .select([providerName, providerColor])
      .where('geoRegion', 'is not', null)
      .orderBy((eb) => eb.fn('lower', ['name']))
      .orderBy('id')
      .execute(),
    db.selectFrom('server').select(['idDatacenter', 'name']).orderBy('name').orderBy('id').execute()
  ])
  const names = Map.groupBy(servers, (server) => server.idDatacenter)

  return {
    view: view ?? null,
    locations: datacenters.map((row) => ({
      id: row.id,
      name: row.name,
      idDatacenterProvider: row.idDatacenterProvider,
      providerName: row.providerName,
      providerColor: row.providerColor,
      geoRegion: toGeoRegion(row) as GeoRegionView,
      servers: (names.get(row.id) ?? []).map((server) => server.name)
    }))
  }
}

/** `Query.geoRegionSearch`. The text is checked before the search is counted, and counted before it is sent. */
export async function searchGeoRegions(
  _parent: unknown,
  args: { query: string },
  { redis, keys, geocode }: RequestContext
): Promise<GeoRegionView[]> {
  const query = readRequiredText(args.query, GEO_SEARCH_MAX)

  await assertUnderRateLimit(redis, keys, RATE_LIMITS.geoSearch, GEO_SEARCH_IDENTITY)

  const places = await geocode(query)

  if (places === undefined) throw new AppError('GEOCODER_UNAVAILABLE')

  return places
}

/** `Mutation.saveDatacenterMapView`: one row for the admin, replaced on every move of the map. */
export async function saveDatacenterMapView(
  _parent: unknown,
  args: { view: MapViewInput },
  { db }: RequestContext
): Promise<boolean> {
  const view = readMapView(args.view)

  await db
    .insertInto('datacenterMapView')
    .values({ idAdmin: MAP_VIEW_ADMIN, ...view })
    .onConflict((conflict) => conflict.column('idAdmin').doUpdateSet(view))
    .execute()

  return true
}

/** `Datacenter.mapView`: where the map on this datacenter's page was last left, `null` until it was. */
export async function getDatacenterDetailMapView(
  parent: { id: string },
  _args: unknown,
  { db }: RequestContext
): Promise<MapViewInput | null> {
  const view = await db
    .selectFrom('datacenterDetailMapView')
    .select(['latitude', 'longitude', 'zoom'])
    .where('idDatacenter', '=', parent.id)
    .executeTakeFirst()

  return view ?? null
}

/** `Mutation.saveDatacenterDetailMapView`: one row per datacenter, replaced on every move of the map on its page. */
export async function saveDatacenterDetailMapView(
  _parent: unknown,
  args: { id: string; view: MapViewInput },
  { db }: RequestContext
): Promise<boolean> {
  const id = readId(args.id)
  const view = readMapView(args.view)

  orNotFound(await db.selectFrom('datacenter').select('id').where('id', '=', id).executeTakeFirst())

  await db
    .insertInto('datacenterDetailMapView')
    .values({ idDatacenter: id, ...view })
    .onConflict((conflict) => conflict.column('idDatacenter').doUpdateSet(view))
    .execute()

  return true
}
