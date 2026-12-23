import { describe, expect, it } from 'vitest'

import { createGeocoder, GEOCODER_TIMEOUT_MS, GeocoderError } from '../../src/modules/datacenter/geocoder.mts'

/** The geocoder over a `fetch` that answers what a test says. No test reaches OpenStreetMap. */
function geocoder(answer: () => Promise<Response>) {
  const requests: { url: URL; init: RequestInit }[] = []
  const reported: unknown[] = []
  const geocode = createGeocoder({
    fetch: (input, init) => {
      requests.push({ url: new URL(String(input)), init: init ?? {} })

      return answer()
    },
    report: (error) => reported.push(error)
  })

  return { geocode, requests, reported }
}

const json =
  (body: unknown, status = 200) =>
  () =>
    Promise.resolve(new Response(JSON.stringify(body), { status }))

const ENTRY = { display_name: ' Falkenstein, Saxony, Germany ', lat: '50.4779', lon: '12.3713' }
const PLACE = { name: 'Falkenstein, Saxony, Germany', latitude: 50.4779, longitude: 12.3713 }

describe('createGeocoder', () => {
  it('asks OpenStreetMap for five places in English, saying who asks, following no redirect and waiting five seconds', async () => {
    const { geocode, requests, reported } = geocoder(json([ENTRY]))

    expect(await geocode('Falkenstein & co')).toEqual([PLACE])
    expect(reported).toEqual([])

    const [{ url, init }] = requests as [{ url: URL; init: RequestInit }]

    expect(`${url.origin}${url.pathname}`).toBe('https://nominatim.openstreetmap.org/search')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: 'Falkenstein & co',
      format: 'jsonv2',
      limit: '5',
      'accept-language': 'en'
    })
    expect(init.headers).toEqual({ 'user-agent': 'qPanel datacenter map' })
    expect(init.redirect).toBe('error')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(init.signal?.aborted).toBe(false)
    expect(GEOCODER_TIMEOUT_MS).toBe(5000)
  })

  it.each([
    ['nothing', null],
    ['no name', { lat: '1', lon: '2' }],
    ['a blank name', { display_name: ' ', lat: '1', lon: '2' }],
    ['a name that is no text', { display_name: 7, lat: '1', lon: '2' }],
    ['no latitude', { display_name: 'x', lon: '2' }],
    ['a blank longitude', { display_name: 'x', lat: '1', lon: '' }],
    ['a latitude off the globe', { display_name: 'x', lat: '91', lon: '2' }],
    ['a longitude off the globe', { display_name: 'x', lat: '1', lon: '181' }]
  ])('leaves out an entry with %s', async (_label, entry) => {
    const { geocode } = geocoder(json([entry, ENTRY]))

    expect(await geocode('x')).toEqual([PLACE])
  })

  it('cuts a name at 300 characters', async () => {
    const { geocode } = geocoder(json([{ ...ENTRY, display_name: 'x'.repeat(301) }]))

    expect((await geocode('x'))?.[0]?.name).toHaveLength(300)
  })

  it.each([
    ['refuses', json([], 429), 'HTTP_429'],
    ['answers no list', json({ error: 'no' }), 'NOT_A_LIST']
  ])('answers nothing and reports only a code when the service %s', async (_label, answer, code) => {
    const { geocode, reported } = geocoder(answer)

    expect(await geocode('secret place')).toBeUndefined()
    expect(reported).toEqual([new GeocoderError(code)])
    expect(reported[0]).toMatchObject({ name: 'GeocoderError', message: 'The place search failed', code })
  })

  it('answers nothing and reports the failure when the request fails', async () => {
    const failure = new TypeError('fetch failed')
    const { geocode, reported } = geocoder(() => Promise.reject(failure))

    expect(await geocode('x')).toBeUndefined()
    expect(reported).toEqual([failure])
  })
})
