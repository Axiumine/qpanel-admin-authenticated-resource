import type { ErrorReporter } from '../../errors/report.mts'
import { GEO_REGION_NAME_MAX, isLatitude, isLongitude } from './input.mts'
import type { GeoRegionView } from './model.mts'

// OpenStreetMap's own geocoder. Its usage policy asks for a User-Agent that names the application, at most one request a
// second (the caller's rate limit) and no search while the user types (the SPA searches on a button).
export const GEOCODER_URL = 'https://nominatim.openstreetmap.org/search'
export const GEOCODER_USER_AGENT = 'qPanel datacenter map'
export const GEOCODER_TIMEOUT_MS = 5000
export const GEOCODER_RESULTS = 5

/** A search that did not give a list of places. Only the code travels to a report: the query and the answer never do. */
export class GeocoderError extends Error {
  readonly code: string

  constructor(code: string) {
    super('The place search failed')
    this.name = 'GeocoderError'
    this.code = code
  }
}

/** The places that match a text, or `undefined` when the search failed (and was reported). */
export type Geocode = (query: string) => Promise<GeoRegionView[] | undefined>

/** One entry of the answer as a place, or nothing for one that lacks a name or a point on the globe. */
function toPlace(item: unknown): GeoRegionView[] {
  const { display_name: displayName, lat, lon } = (item ?? {}) as Record<string, unknown>
  const name = typeof displayName === 'string' ? displayName.trim().slice(0, GEO_REGION_NAME_MAX) : ''
  // `parseFloat`, not `Number`: a missing or blank coordinate is `NaN` and not zero.
  const latitude = Number.parseFloat(String(lat))
  const longitude = Number.parseFloat(String(lon))

  return name !== '' && isLatitude(latitude) && isLongitude(longitude) ? [{ name, latitude, longitude }] : []
}

/** The places of one answer. Throws a `GeocoderError` for an answer that is no list of places. */
async function search(fetch: typeof globalThis.fetch, url: URL): Promise<GeoRegionView[]> {
  const response = await fetch(url, {
    headers: { 'user-agent': GEOCODER_USER_AGENT },
    redirect: 'error',
    signal: AbortSignal.timeout(GEOCODER_TIMEOUT_MS)
  })

  if (!response.ok) throw new GeocoderError(`HTTP_${response.status}`)

  const body: unknown = await response.json()

  if (!Array.isArray(body)) throw new GeocoderError('NOT_A_LIST')

  return body.flatMap(toPlace)
}

export function createGeocoder({ fetch, report }: { fetch: typeof globalThis.fetch; report: ErrorReporter }): Geocode {
  return async (query) => {
    const url = new URL(GEOCODER_URL)

    url.search = new URLSearchParams({
      q: query,
      format: 'jsonv2',
      limit: String(GEOCODER_RESULTS),
      'accept-language': 'en'
    }).toString()

    try {
      return await search(fetch, url)
    } catch (error) {
      report(error)

      return undefined
    }
  }
}
