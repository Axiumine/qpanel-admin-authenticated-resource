import type { DatacenterTable } from '@axiumine/qpanel-common/db/schema'
import type { Selectable } from 'kysely'

/** A datacenter's place in the world. */
export interface GeoRegionView {
  readonly name: string
  readonly latitude: number
  readonly longitude: number
}

/** The datacenter as GraphQL answers it. */
export interface DatacenterView {
  readonly id: string
  readonly name: string
  readonly idDatacenterProvider: string | null
  readonly providerName: string | null
  readonly region: string | null
  readonly geoRegion: GeoRegionView | null
  readonly notes: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

/** The GEO Region of a row. The table holds the name and both coordinates, or none of the three (`datacenter_geo_complete`). */
export function toGeoRegion(row: Selectable<DatacenterTable>): GeoRegionView | null {
  return row.geoRegion === null
    ? null
    : { name: row.geoRegion, latitude: row.latitude as number, longitude: row.longitude as number }
}

/** A `datacenter` row with the name of the provider it points at, which every read and write adds (`query.mts`). */
export type DatacenterRow = Selectable<DatacenterTable> & { readonly providerName: string | null }

export function toDatacenter(row: DatacenterRow): DatacenterView {
  return {
    id: row.id,
    name: row.name,
    idDatacenterProvider: row.idDatacenterProvider,
    providerName: row.providerName,
    region: row.region,
    geoRegion: toGeoRegion(row),
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  }
}
