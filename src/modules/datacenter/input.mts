import { AppError } from '../../errors/appError.mts'
import { readReferenceId } from '../../input/id.mts'
import { readNotes, readOptionalText, readRequiredText } from '../../input/text.mts'

/** The caps of the datacenter's texts. The columns are unbounded `text`; these are the limits of this service, and the SPA's. */
export const DATACENTER_NAME_MAX = 100
export const DATACENTER_REGION_MAX = 100
/** A place's full name as OpenStreetMap writes it: street, town, county, state, country. */
export const GEO_REGION_NAME_MAX = 300
/** What a place search may ask for. */
export const GEO_SEARCH_MAX = 200
/** The deepest zoom level of OpenStreetMap's tiles. */
export const MAP_ZOOM_MAX = 19

/** A place in the world, as an operation receives it. */
export interface GeoRegionInput {
  readonly name: string
  readonly latitude: number
  readonly longitude: number
}

/** Where the map was left, as `saveDatacenterMapView` receives it. */
export interface MapViewInput {
  readonly latitude: number
  readonly longitude: number
  readonly zoom: number
}

export function isLatitude(value: number): boolean {
  return value >= -90 && value <= 90
}

export function isLongitude(value: number): boolean {
  return value >= -180 && value <= 180
}

/** The fields of a datacenter as an operation receives them: every one may be absent. `name` takes no `null`; the others do (which clears them). */
export interface DatacenterFieldsInput {
  readonly name?: string | null
  readonly idDatacenterProvider?: string | null
  readonly region?: string | null
  readonly geoRegion?: GeoRegionInput | null
  readonly notes?: string | null
}

/** What `createDatacenter` receives: the schema makes `name` required. */
export type DatacenterCreateInput = DatacenterFieldsInput & { readonly name: string }

/** What `updateDatacenter` receives: every field may be absent, which leaves the column alone. */
export type DatacenterUpdateInput = DatacenterFieldsInput

/** The columns an operation writes, validated. A column that is absent here is not written. */
export interface DatacenterValues {
  name?: string
  idDatacenterProvider?: string | null
  region?: string | null
  geoRegion?: string | null
  latitude?: number | null
  longitude?: number | null
  notes?: string | null
}

/** The name, trimmed, 1 to 100 characters. A `null` (an update that names the field and gives no value) is as blank as `''`. */
export function readDatacenterName(raw: string | null): string {
  return readRequiredText(raw ?? '', DATACENTER_NAME_MAX)
}

/** An optional text: trimmed, `null` for a blank one and for a `null`, `BAD_USER_INPUT` for one over `max` characters. */
function readOptional(raw: string | null, max: number): string | null {
  return raw === null ? null : readOptionalText(raw, max)
}

/** The three columns of a GEO Region, which are set and cleared together: a named place on the globe, or `null` for none. */
function readGeoRegion(raw: GeoRegionInput | null): Pick<DatacenterValues, 'geoRegion' | 'latitude' | 'longitude'> {
  if (raw === null) return { geoRegion: null, latitude: null, longitude: null }

  if (!isLatitude(raw.latitude) || !isLongitude(raw.longitude)) throw new AppError('BAD_USER_INPUT')

  return { geoRegion: readRequiredText(raw.name, GEO_REGION_NAME_MAX), latitude: raw.latitude, longitude: raw.longitude }
}

/** The view `saveDatacenterMapView` stores: a point on the globe and a zoom level the tiles have. */
export function readMapView({ latitude, longitude, zoom }: MapViewInput): MapViewInput {
  if (!isLatitude(latitude) || !isLongitude(longitude) || zoom < 0 || zoom > MAP_ZOOM_MAX) throw new AppError('BAD_USER_INPUT')

  return { latitude, longitude, zoom }
}

/** The columns the input names besides the name, each validated. A field the input does not name is not in the answer. */
function readDatacenterFields(input: DatacenterFieldsInput): DatacenterValues {
  const values: DatacenterValues = {}

  if (input.idDatacenterProvider !== undefined) {
    values.idDatacenterProvider = input.idDatacenterProvider === null ? null : readReferenceId(input.idDatacenterProvider)
  }
  if (input.region !== undefined) values.region = readOptional(input.region, DATACENTER_REGION_MAX)
  if (input.geoRegion !== undefined) Object.assign(values, readGeoRegion(input.geoRegion))
  if (input.notes !== undefined) values.notes = readNotes(input.notes)

  return values
}

/**
 * The row `createDatacenter` inserts. A datacenter has a region, a GEO Region or both; an update that would leave neither is
 * refused by the table (`datacenter_region_required`), which knows what the row already holds.
 */
export function readDatacenterCreate(input: DatacenterCreateInput): DatacenterValues & { name: string } {
  const values = { ...readDatacenterFields(input), name: readDatacenterName(input.name) }

  if (!values.region && !values.geoRegion) throw new AppError('BAD_USER_INPUT')

  return values
}

/** The columns `updateDatacenter` sets: only what the input names. */
export function readDatacenterUpdate(input: DatacenterUpdateInput): DatacenterValues {
  return {
    ...readDatacenterFields(input),
    ...(input.name === undefined ? {} : { name: readDatacenterName(input.name) })
  }
}
