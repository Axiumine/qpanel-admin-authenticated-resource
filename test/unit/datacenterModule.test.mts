import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { KEYS, liveSession, TOKEN } from '../support/session.mts'

/**
 * The datacenter operations over the real Koa and Apollo stack and a fake PostgreSQL: the SQL each one sends, the order of the
 * checks, what the service says to the client.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

async function start(config: Parameters<typeof startTestApp>[0] = {}): Promise<TestApp> {
  running = await startTestApp(config)

  return running
}

const ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const PROVIDER = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0009'
const PROVIDERS = '"qpanel"."datacenter_provider"'
/** The subquery that names a row's provider, as every read and write adds it. */
const NAME_OF_PROVIDER = `(select ${PROVIDERS}."name" from ${PROVIDERS} where ${PROVIDERS}."id" = "qpanel"."datacenter"."id_datacenter_provider"`
const PROVIDER_NAME = `${NAME_OF_PROVIDER}) as "provider_name"`
const PROVIDER_COLOR = `(select ${PROVIDERS}."color" from ${PROVIDERS} where ${PROVIDERS}."id" = "qpanel"."datacenter"."id_datacenter_provider") as "provider_color"`
const CREATED = new Date('2026-11-28T10:00:00.123Z')
const UPDATED = new Date('2026-11-28T11:30:00.456Z')

const ROW = {
  id: ID,
  name: 'Hetzner FSN1',
  id_datacenter_provider: PROVIDER,
  provider_name: 'Hetzner',
  region: 'fsn1',
  geo_region: 'Falkenstein, Saxony, Germany',
  latitude: 50.4779,
  longitude: 12.3713,
  notes: 'main rack',
  created_at: CREATED,
  updated_at: UPDATED
}

const FIELDS = 'id name idDatacenterProvider providerName region geoRegion { name latitude longitude } notes createdAt updatedAt'
const GEO_REGION = { name: 'Falkenstein, Saxony, Germany', latitude: 50.4779, longitude: 12.3713 }
const EXPECTED = {
  id: ID,
  name: 'Hetzner FSN1',
  idDatacenterProvider: PROVIDER,
  providerName: 'Hetzner',
  region: 'fsn1',
  geoRegion: GEO_REGION,
  notes: 'main rack',
  createdAt: '2026-11-28T10:00:00.123Z',
  updatedAt: '2026-11-28T11:30:00.456Z'
}

/** Every operation of the module, with variables that pass every check, so that a refusal can only be the session's. */
const OPERATIONS: [string, string][] = [
  ['datacenters', '{ datacenters { total } }'],
  ['datacenter', `{ datacenter(id: "${ID}") { id } }`],
  ['createDatacenter', 'mutation { createDatacenter(input: { name: "x", region: "r" }) { id } }'],
  ['datacenterMap', '{ datacenterMap { locations { id } } }'],
  ['geoRegionSearch', '{ geoRegionSearch(query: "x") { name } }'],
  ['saveDatacenterMapView', 'mutation { saveDatacenterMapView(view: { latitude: 1, longitude: 2, zoom: 3 }) }'],
  [
    'saveDatacenterDetailMapView',
    `mutation { saveDatacenterDetailMapView(id: "${ID}", view: { latitude: 1, longitude: 2, zoom: 3 }) }`
  ],
  ['updateDatacenter', `mutation { updateDatacenter(id: "${ID}", input: {}) { id } }`],
  ['deleteDatacenter', `mutation { deleteDatacenter(id: "${ID}") }`]
]

describe('every operation of the datacenter module', () => {
  it.each(OPERATIONS)(
    '%s needs the session: without one it is refused before the body is read and nothing reaches PostgreSQL',
    async (_name, query) => {
      const app = await start()
      const response = await app.post({ query }, { authorization: `Bearer ${TOKEN.replace('access:', 'refresh:')}` })

      expect(response.status).toBe(498)
      expect(app.fakeDb.statements).toEqual([])
    }
  )

  it.each(OPERATIONS)('%s runs with the session', async (_name, query) => {
    const app = await start({ db: { rows: () => [ROW] } })
    const response = await app.post({ query })

    expect(response.status).toBe(200)
  })
})

describe('datacenter operations over a fake PostgreSQL', () => {
  it('lists a page: the search is a parameter, escaped, over the name, the provider and both regions, and the answer carries the total', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '7' }] : [ROW]) } })
    const response = await app.post({
      query: `query ($search: String) { datacenters(search: $search, limit: 10, offset: 20) { total items { ${FIELDS} } } }`,
      variables: { search: '  100%_x\\ ' }
    })

    expect(response.json()).toEqual({ data: { datacenters: { total: 7, items: [EXPECTED] } } })

    const pattern = '%100\\%\\_x\\\\%'
    const [items, count] = [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))

    expect(items?.parameters).toEqual([pattern, pattern, pattern, pattern, 10, 20])
    expect(count?.parameters).toEqual([pattern, pattern, pattern, pattern])
    expect(items?.sql).toContain(
      `"name" ilike $1 or exists ${NAME_OF_PROVIDER} and ${PROVIDERS}."name" ilike $2) or "region" ilike $3 or "geo_region" ilike $4`
    )
    expect(items?.sql).toContain('order by lower("name") asc nulls last, "id" asc')
    expect(items?.sql.startsWith(`select *, ${PROVIDER_NAME} from "qpanel"."datacenter" where `)).toBe(true)
  })

  it('lists everything when there is no search, with no where clause', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '0' }] : []) } })

    await app.post({ query: '{ datacenters { total items { id } } }' })

    const [items, count] = [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))

    expect(items?.sql).toBe(
      `select *, ${PROVIDER_NAME} from "qpanel"."datacenter" order by lower("name") asc nulls last, "id" asc limit $1 offset $2`
    )
    expect(items?.parameters).toEqual([25, 0])
    expect(count?.sql).toBe('select count(*) as "total" from "qpanel"."datacenter"')
  })

  it.each([
    ['NAME', 'order by lower("name") desc nulls last, "id" desc'],
    ['GEO_REGION', 'order by lower("geo_region") desc nulls last, "id" desc'],
    ['CREATED_AT', 'order by "created_at" desc nulls last, "id" desc'],
    ['UPDATED_AT', 'order by "updated_at" desc nulls last, "id" desc']
  ])('orders by the column %s names, never by a name from the caller', async (field, expected) => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '0' }] : []) } })

    await app.post({ query: `{ datacenters(sort: { field: ${field}, direction: DESC }) { total } }` })

    expect(app.fakeDb.statements.find((sql) => sql.includes(' order by '))).toContain(expected)

    const refused = await app.post({
      query: '{ datacenters(sort: { field: "name; drop table datacenter", direction: ASC }) { total } }'
    })

    expect(refused.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_REQUEST' } }] })
  })

  it('asks for nothing from PostgreSQL when a check fails first', async () => {
    const app = await start()
    const refusals: [string, string][] = [
      ['a limit of 0', '{ datacenters(limit: 0) { total } }'],
      ['a limit of 101', '{ datacenters(limit: 101) { total } }'],
      ['a negative offset', '{ datacenters(offset: -1) { total } }'],
      ['a blank name', 'mutation { createDatacenter(input: { name: "  " }) { id } }'],
      ['a name over 100 characters', `mutation { createDatacenter(input: { name: "${'x'.repeat(101)}" }) { id } }`],
      [
        'a provider that is no id',
        'mutation { createDatacenter(input: { name: "x", idDatacenterProvider: "Hetzner" }) { id } }'
      ],
      ['no region of either kind', 'mutation { createDatacenter(input: { name: "x" }) { id } }'],
      ['a null name on an update', `mutation { updateDatacenter(id: "${ID}", input: { name: null }) { id } }`]
    ]

    for (const [label, query] of refusals) {
      const response = await app.post({ query })

      expect(response.json(), label).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    }

    for (const query of [
      `{ datacenter(id: "nope") { id } }`,
      `mutation { updateDatacenter(id: "nope", input: {}) { id } }`,
      `mutation { deleteDatacenter(id: "nope") }`
    ]) {
      expect((await app.post({ query })).json()).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    }

    expect(app.fakeDb.statements).toEqual([])
    expect(app.reported).toEqual([])
  })

  it('answers NOT_FOUND when the statement finds no row, and the datacenter when it does', async () => {
    const none = await start()

    expect((await none.post({ query: `{ datacenter(id: "${ID}") { id } }` })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(
      (await none.post({ query: `mutation { updateDatacenter(id: "${ID}", input: { name: "x" }) { id } }` })).json()
    ).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    expect((await none.post({ query: `mutation { deleteDatacenter(id: "${ID}") }` })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    await none.stop()

    const some = await start({ db: { rows: () => [ROW] } })

    expect((await some.post({ query: `{ datacenter(id: "${ID}") { ${FIELDS} } }` })).json()).toEqual({
      data: { datacenter: EXPECTED }
    })
    expect(some.fakeDb.queries[0]).toEqual({
      sql: `select *, ${PROVIDER_NAME} from "qpanel"."datacenter" where "id" = $1`,
      parameters: [ID]
    })
    expect((await some.post({ query: `mutation { deleteDatacenter(id: "${ID}") }` })).json()).toEqual({
      data: { deleteDatacenter: true }
    })
    expect(some.fakeDb.queries[1]).toEqual({
      sql: 'delete from "qpanel"."datacenter" where "id" = $1 returning "id"',
      parameters: [ID]
    })
  })

  it('inserts the validated columns and answers the stored row', async () => {
    const app = await start({ db: { rows: () => [ROW] } })
    const response = await app.post({
      query: `mutation ($input: DatacenterInput!) { createDatacenter(input: $input) { ${FIELDS} } }`,
      variables: { input: { name: ' Hetzner FSN1 ', idDatacenterProvider: PROVIDER, region: ' fsn1 ', notes: null } }
    })

    expect(response.json()).toEqual({ data: { createDatacenter: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      { sql: `select "id" from ${PROVIDERS} where "id" = $1`, parameters: [PROVIDER] },
      {
        sql: `insert into "qpanel"."datacenter" ("id_datacenter_provider", "region", "notes", "name") values ($1, $2, $3, $4) returning *, ${PROVIDER_NAME}`,
        parameters: [PROVIDER, 'fsn1', null, 'Hetzner FSN1']
      }
    ])
  })

  it('writes what the input names and always touches updated_at', async () => {
    const app = await start({ db: { rows: () => [ROW] } })
    const response = await app.post({
      query: `mutation { updateDatacenter(id: "${ID}", input: { region: " fsn1 " }) { ${FIELDS} } }`
    })

    expect(response.json()).toEqual({ data: { updateDatacenter: EXPECTED } })
    expect(app.fakeDb.queries[0]).toEqual({
      sql: `update "qpanel"."datacenter" set "region" = $1, "updated_at" = now() where "id" = $2 returning *, ${PROVIDER_NAME}`,
      parameters: ['fsn1', ID]
    })
  })

  it.each([
    [
      'createDatacenter',
      `mutation { createDatacenter(input: { name: "x", region: "r", idDatacenterProvider: "${PROVIDER}" }) { id } }`
    ],
    ['updateDatacenter', `mutation { updateDatacenter(id: "${ID}", input: { idDatacenterProvider: "${PROVIDER}" }) { id } }`]
  ])('%s refuses a provider that does not exist, and writes nothing', async (_name, query) => {
    const app = await start()
    const response = await app.post({ query })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.queries).toEqual([{ sql: `select "id" from ${PROVIDERS} where "id" = $1`, parameters: [PROVIDER] }])
  })

  it.each([
    ['23505', 'CONFLICT'],
    ['23001', 'CONFLICT'],
    ['23514', 'BAD_USER_INPUT']
  ])('answers a driver error with SQLSTATE %s as %s, and reports nothing', async (code, expected) => {
    const app = await start({
      db: { failsOn: /./u, failure: Object.assign(new Error('duplicate key value violates "datacenter_name_unique"'), { code }) }
    })
    const response = await app.post({ query: 'mutation { createDatacenter(input: { name: "OVH", region: "r" }) { id } }' })

    expect(response.json()).toEqual({
      data: null,
      errors: [{ message: expect.any(String) as string, extensions: { code: expected } }]
    })
    expect(response.text).not.toContain('datacenter_name_unique')
    expect(app.reported).toEqual([])
  })

  it('masks any other database failure as a 500 and reports it', async () => {
    const app = await start({ db: { failsOn: /./u, failure: Object.assign(new Error('deadlock detected'), { code: '40P01' }) } })
    const response = await app.post({ query: '{ datacenters { total } }' })

    expect(response.json()).toMatchObject({
      errors: [{ message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }]
    })
    expect(response.text).not.toContain('deadlock')
    expect(app.reported).toHaveLength(1)
  })
})

describe('the datacenter map over a fake PostgreSQL and Redis', () => {
  const MAP =
    '{ datacenterMap { view { latitude longitude zoom } locations { id name idDatacenterProvider providerName providerColor geoRegion { name latitude longitude } servers } } }'
  const OTHER = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
  const SEARCH = 'query ($query: String!) { geoRegionSearch(query: $query) { name latitude longitude } }'
  const SAVE = 'mutation ($view: DatacenterMapViewInput!) { saveDatacenterMapView(view: $view) }'

  it('answers the datacenters that have a GEO Region, each with its servers, and the view the map was left at', async () => {
    const app = await start({
      db: {
        rows: (sql) => {
          if (sql.includes('"datacenter_map_view"')) return [{ latitude: 45, longitude: 9, zoom: 6 }]
          if (sql.includes('"qpanel"."server"'))
            return [
              { id_datacenter: ID, name: 'app1' },
              { id_datacenter: 'elsewhere', name: 'other' },
              { id_datacenter: ID, name: 'db1' }
            ]

          return [
            { ...ROW, provider_color: '#ff0000' },
            { ...ROW, id: OTHER, name: 'OVH', id_datacenter_provider: null, provider_name: null, provider_color: null }
          ]
        }
      }
    })
    const response = await app.post({ query: MAP })
    const location = {
      id: ID,
      name: 'Hetzner FSN1',
      idDatacenterProvider: PROVIDER,
      providerName: 'Hetzner',
      providerColor: '#ff0000',
      geoRegion: GEO_REGION
    }

    expect(response.json()).toEqual({
      data: {
        datacenterMap: {
          view: { latitude: 45, longitude: 9, zoom: 6 },
          locations: [
            { ...location, servers: ['app1', 'db1'] },
            {
              ...location,
              id: OTHER,
              name: 'OVH',
              idDatacenterProvider: null,
              providerName: null,
              providerColor: null,
              servers: []
            }
          ]
        }
      }
    })
    expect(app.fakeDb.queries).toEqual([
      {
        sql: 'select "latitude", "longitude", "zoom" from "qpanel"."datacenter_map_view" where "id_admin" = $1',
        parameters: [1]
      },
      {
        sql: `select *, ${PROVIDER_NAME}, ${PROVIDER_COLOR} from "qpanel"."datacenter" where "geo_region" is not null order by lower("name"), "id"`,
        parameters: []
      },
      { sql: 'select "id_datacenter", "name" from "qpanel"."server" order by "name", "id"', parameters: [] }
    ])
  })

  it('has no view until one was saved', async () => {
    const app = await start()

    expect((await app.post({ query: MAP })).json()).toEqual({ data: { datacenterMap: { view: null, locations: [] } } })
  })

  it('keeps the view in the one row of the admin, replacing it', async () => {
    const app = await start()
    const view = { latitude: 45.5, longitude: 9.25, zoom: 7 }

    expect((await app.post({ query: SAVE, variables: { view } })).json()).toEqual({ data: { saveDatacenterMapView: true } })
    expect(app.fakeDb.queries).toEqual([
      {
        sql: 'insert into "qpanel"."datacenter_map_view" ("id_admin", "latitude", "longitude", "zoom") values ($1, $2, $3, $4) on conflict ("id_admin") do update set "latitude" = $5, "longitude" = $6, "zoom" = $7',
        parameters: [1, 45.5, 9.25, 7, 45.5, 9.25, 7]
      }
    ])
  })

  it('refuses a view off the map and stores nothing', async () => {
    const app = await start()
    const response = await app.post({ query: SAVE, variables: { view: { latitude: 0, longitude: 0, zoom: 20 } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toEqual([])
  })

  const DETAIL_VIEW = `{ datacenter(id: "${ID}") { mapView { latitude longitude zoom } } }`
  const SAVE_DETAIL = 'mutation ($id: ID!, $view: DatacenterMapViewInput!) { saveDatacenterDetailMapView(id: $id, view: $view) }'

  it('answers the view the map of one datacenter was left at, and none until it was', async () => {
    const view = { latitude: 45, longitude: 9, zoom: 6 }
    const left = await start({
      db: { rows: (sql) => (sql.includes('"datacenter_detail_map_view"') ? [view] : [ROW]) }
    })

    expect((await left.post({ query: DETAIL_VIEW })).json()).toEqual({ data: { datacenter: { mapView: view } } })
    expect(left.fakeDb.queries[1]).toEqual({
      sql: 'select "latitude", "longitude", "zoom" from "qpanel"."datacenter_detail_map_view" where "id_datacenter" = $1',
      parameters: [ID]
    })
    await left.stop()

    const never = await start({ db: { rows: (sql) => (sql.includes('"datacenter_detail_map_view"') ? [] : [ROW]) } })

    expect((await never.post({ query: DETAIL_VIEW })).json()).toEqual({ data: { datacenter: { mapView: null } } })
  })

  it('keeps the view in the one row of a datacenter that is there, replacing it', async () => {
    const app = await start({ db: { rows: () => [ROW] } })
    const view = { latitude: 45.5, longitude: 9.25, zoom: 7 }
    const response = await app.post({ query: SAVE_DETAIL, variables: { id: ID, view } })

    expect(response.json()).toEqual({ data: { saveDatacenterDetailMapView: true } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'select "id" from "qpanel"."datacenter" where "id" = $1', parameters: [ID] },
      {
        sql: 'insert into "qpanel"."datacenter_detail_map_view" ("id_datacenter", "latitude", "longitude", "zoom") values ($1, $2, $3, $4) on conflict ("id_datacenter") do update set "latitude" = $5, "longitude" = $6, "zoom" = $7',
        parameters: [ID, 45.5, 9.25, 7, 45.5, 9.25, 7]
      }
    ])
  })

  it.each([
    ['of a datacenter that is not there', ID, 7, 'NOT_FOUND', 1],
    ['of an id that is none', 'nope', 7, 'NOT_FOUND', 0],
    ['off the map', ID, 20, 'BAD_USER_INPUT', 0]
  ])('refuses the view %s and stores nothing', async (_label, id, zoom, code, statements) => {
    const app = await start()
    const response = await app.post({ query: SAVE_DETAIL, variables: { id, view: { latitude: 0, longitude: 0, zoom } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code } }] })
    expect(app.fakeDb.queries).toHaveLength(statements)
  })

  it('searches the trimmed text and answers the places, counting the search for the whole panel', async () => {
    const searched: string[] = []
    const app = await start({
      geocode: (query) => {
        searched.push(query)

        return Promise.resolve([GEO_REGION])
      }
    })
    const response = await app.post({ query: SEARCH, variables: { query: '  Falkenstein ' } })

    expect(response.json()).toEqual({ data: { geoRegionSearch: [GEO_REGION] } })
    expect(searched).toEqual(['Falkenstein'])
    expect(app.redis.calls).toContain(`incr ${KEYS.rateLimit('geo-search', 'openstreetmap')}`)
  })

  it.each([
    ['a blank text', '  '],
    ['a text over 200 characters', 'x'.repeat(201)]
  ])('refuses %s without counting or searching', async (_label, query) => {
    let searches = 0
    const app = await start({ geocode: () => Promise.resolve([]).finally(() => (searches += 1)) })
    const response = await app.post({ query: SEARCH, variables: { query } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(searches).toBe(0)
    expect(app.redis.calls.filter((call) => call.startsWith('incr'))).toEqual([])
  })

  it('sends no second search within the second', async () => {
    let searches = 0
    const app = await start({
      redis: { ...liveSession(1800), counters: { [KEYS.rateLimit('geo-search', 'openstreetmap')]: 1 } },
      geocode: () => Promise.resolve([]).finally(() => (searches += 1))
    })
    const response = await app.post({ query: SEARCH, variables: { query: 'x' } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'RATE_LIMITED' } }] })
    expect(searches).toBe(0)
  })

  it('says the search is not available when it failed', async () => {
    const app = await start({ geocode: () => Promise.resolve(undefined) })
    const response = await app.post({ query: SEARCH, variables: { query: 'x' } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'GEOCODER_UNAVAILABLE' } }] })
  })
})
