import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase, useEmptyAdminTable } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The datacenter operations against the real thing: PostgreSQL as `qpanel_test_app` (the real SQL, the unique name, the restrict
 * that a node's foreign key puts on the delete, the real `ILIKE`) and the Redis cluster as `qpanel_dev` (the session). Every row
 * carries this file's run prefix in its name, a test reads only what carries it and deletes what it made. Never the `admin` row.
 */
const PREFIX = newRunPrefix()

let service: LiveService
let db: Kysely<Database>
let authorization: string
/** The texts the service asked OpenStreetMap for: a stand-in answers, one place. */
const searched: string[] = []

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService({
    fetch: (input) => {
      searched.push(new URL(String(input)).searchParams.get('q') as string)

      return Promise.resolve(
        new Response(
          JSON.stringify([
            { display_name: GEO_REGION.name, lat: String(GEO_REGION.latitude), lon: String(GEO_REGION.longitude) }
          ])
        )
      )
    }
  })
  authorization = (await service.login()).authorization
})

afterAll(async () => {
  await clean()
  await service.stop()
  await db.destroy()
})

afterEach(clean)

/** Deletes what this file made: the instances that name its datacenters first (their nodes go with them, and restrict the datacenters). */
async function clean() {
  await db.deleteFrom('dbInstance').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('datacenter').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('datacenterProvider').where('name', 'like', `${PREFIX}%`).execute()
}

/** A provider of this file, its name prefixed, made once for a test however many times it is asked for. */
async function providerId(name: string): Promise<string> {
  const { id } = await db
    .insertInto('datacenterProvider')
    .values({ name: `${PREFIX}${name}` })
    .onConflict((conflict) => conflict.column('name').doUpdateSet({ username: null }))
    .returning('id')
    .executeTakeFirstOrThrow()

  return id
}

const FIELDS = 'id name idDatacenterProvider providerName region geoRegion { name latitude longitude } notes createdAt updatedAt'
const GEO_REGION = { name: 'Falkenstein, Saxony, Germany', latitude: 50.4779, longitude: 12.3713 }
const GEO_COLUMNS = { geoRegion: GEO_REGION.name, latitude: GEO_REGION.latitude, longitude: GEO_REGION.longitude }
const CREATE = `mutation ($input: DatacenterInput!) { createDatacenter(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: DatacenterUpdateInput!) { updateDatacenter(id: $id, input: $input) { ${FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteDatacenter(id: $id) }'
const GET = `query ($id: ID!) { datacenter(id: $id) { ${FIELDS} } }`
const LIST = `query ($search: String, $sort: [DatacenterSort!], $limit: Int, $offset: Int) {
  datacenters(search: $search, sort: $sort, limit: $limit, offset: $offset) { total items { id name providerName region } }
}`

/** Inserts datacenters straight into the table (a list test needs many, and the dates it chooses). Answers their ids by name. */
async function seed(
  rows: { name: string; provider?: string; region?: string; geoRegion?: string; createdAt?: Date; updatedAt?: Date }[]
) {
  const providers = new Map<string, string>()

  for (const { provider } of rows) {
    if (provider !== undefined) providers.set(provider, await providerId(provider))
  }

  const inserted = await db
    .insertInto('datacenter')
    .values(
      rows.map(({ provider, ...row }) => ({
        ...(provider === undefined ? {} : { idDatacenterProvider: providers.get(provider) as string }),
        // A datacenter has a region or a GEO Region (`datacenter_region_required`): a row that names neither gets a GEO Region, so
        // that it has no region to be sorted or searched by.
        ...(row.region === undefined && row.geoRegion === undefined ? GEO_COLUMNS : {}),
        ...row,
        ...(row.geoRegion === undefined ? {} : { latitude: GEO_REGION.latitude, longitude: GEO_REGION.longitude }),
        name: `${PREFIX}${row.name}`
      }))
    )
    .returning(['id', 'name'])
    .execute()

  return new Map(inserted.map((row) => [row.name.slice(PREFIX.length), row.id]))
}

async function names(variables: Record<string, unknown>): Promise<{ names: string[]; total: unknown }> {
  const answer = await gql(service, authorization, LIST, { search: PREFIX, ...variables })
  const page = answer.data?.['datacenters'] as { total: number; items: { name: string }[] }

  return { names: page.items.map((item) => item.name.slice(PREFIX.length)), total: page.total }
}

describe('createDatacenter, datacenter, updateDatacenter, deleteDatacenter', () => {
  it('creates a datacenter, trims every text, reads it back and stores it', async () => {
    const hetzner = await providerId('Hetzner')
    const created = await gql(service, authorization, CREATE, {
      input: { name: `  ${PREFIX}FSN1  `, idDatacenterProvider: hetzner, region: ' fsn1 ', notes: ' main rack ' }
    })
    const datacenter = created.data?.['createDatacenter'] as Record<string, string>
    const row = await db
      .selectFrom('datacenter')
      .selectAll()
      .where('id', '=', datacenter['id'] as string)
      .executeTakeFirstOrThrow()

    expect(created.errors).toBeUndefined()
    expect(datacenter).toEqual({
      id: row.id,
      name: `${PREFIX}FSN1`,
      idDatacenterProvider: hetzner,
      providerName: `${PREFIX}Hetzner`,
      region: 'fsn1',
      geoRegion: null,
      notes: 'main rack',
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString()
    })
    expect(await gql(service, authorization, GET, { id: row.id })).toEqual({ data: { datacenter } })
  })

  it('creates a datacenter with a name and a region and nothing else', async () => {
    const answer = await gql(service, authorization, CREATE, {
      input: { name: `${PREFIX}Bare`, idDatacenterProvider: null, region: 'r', notes: null }
    })

    expect(answer.data?.['createDatacenter']).toMatchObject({
      name: `${PREFIX}Bare`,
      idDatacenterProvider: null,
      providerName: null,
      geoRegion: null,
      notes: null
    })
  })

  it('creates a datacenter with a GEO Region and no region, and stores the three columns', async () => {
    const answer = await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Map`, geoRegion: GEO_REGION } })
    const datacenter = answer.data?.['createDatacenter'] as { id: string }
    const row = await db.selectFrom('datacenter').selectAll().where('id', '=', datacenter.id).executeTakeFirstOrThrow()

    expect(datacenter).toMatchObject({ region: null, geoRegion: GEO_REGION })
    expect(row).toMatchObject(GEO_COLUMNS)
  })

  it('keeps a region or a GEO Region: neither on a create or after an update is BAD_USER_INPUT', async () => {
    expect(codesOf(await gql(service, authorization, CREATE, { input: { name: `${PREFIX}None` } }))).toEqual(['BAD_USER_INPUT'])

    const { id } = (await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Keeps`, region: 'r' } })).data?.[
      'createDatacenter'
    ] as { id: string }

    expect(codesOf(await gql(service, authorization, UPDATE, { id, input: { region: null } }))).toEqual(['BAD_USER_INPUT'])

    const moved = await gql(service, authorization, UPDATE, { id, input: { region: null, geoRegion: GEO_REGION } })

    expect(moved.data?.['updateDatacenter']).toMatchObject({ region: null, geoRegion: GEO_REGION })
    expect(codesOf(await gql(service, authorization, UPDATE, { id, input: { geoRegion: null } }))).toEqual(['BAD_USER_INPUT'])

    const back = await gql(service, authorization, UPDATE, { id, input: { region: 'r2', geoRegion: null } })

    expect(back.data?.['updateDatacenter']).toMatchObject({ region: 'r2', geoRegion: null })
    expect(service.reported).toEqual([])
  })

  it('refuses a provider that is not there with BAD_USER_INPUT, and refuses to delete one a datacenter names', async () => {
    const missing = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'

    expect(
      codesOf(
        await gql(service, authorization, CREATE, {
          input: { name: `${PREFIX}Nobody`, region: 'r', idDatacenterProvider: missing }
        })
      )
    ).toEqual(['BAD_USER_INPUT'])

    const id = await providerId('Named')
    const created = (
      await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Uses`, region: 'r', idDatacenterProvider: id } })
    ).data?.['createDatacenter'] as { id: string }
    const remove = 'mutation ($id: ID!) { deleteDatacenterProvider(id: $id) }'

    expect(codesOf(await gql(service, authorization, remove, { id }))).toEqual(['CONFLICT'])

    await gql(service, authorization, UPDATE, { id: created.id, input: { idDatacenterProvider: null } })

    expect(await gql(service, authorization, remove, { id })).toEqual({ data: { deleteDatacenterProvider: true } })
    expect(service.reported).toEqual([])
  })

  it('updates only what the input names, and moves updatedAt', async () => {
    const me = await providerId('me')
    const created = (
      await gql(service, authorization, CREATE, {
        input: { name: `${PREFIX}Home`, idDatacenterProvider: me, region: 'rack 3', notes: 'n' }
      })
    ).data?.['createDatacenter'] as { id: string; updatedAt: string }

    const renamed = await gql(service, authorization, UPDATE, { id: created.id, input: { name: `${PREFIX}Home lab` } })
    const after = renamed.data?.['updateDatacenter'] as Record<string, string>

    expect(after).toMatchObject({ name: `${PREFIX}Home lab`, providerName: `${PREFIX}me`, region: 'rack 3', notes: 'n' })
    expect(new Date(after['updatedAt'] as string).getTime()).toBeGreaterThan(new Date(created.updatedAt).getTime())
  })

  it('clears the provider with null, and the region and the notes with null or a blank text', async () => {
    const p = await providerId('p')
    const created = (
      await gql(service, authorization, CREATE, {
        input: { name: `${PREFIX}Clear`, idDatacenterProvider: p, region: 'r', geoRegion: GEO_REGION, notes: 'n' }
      })
    ).data?.['createDatacenter'] as { id: string }

    const nulls = await gql(service, authorization, UPDATE, {
      id: created.id,
      input: { idDatacenterProvider: null, region: null, notes: null }
    })

    expect(nulls.data?.['updateDatacenter']).toMatchObject({ providerName: null, region: null, notes: null })

    await gql(service, authorization, UPDATE, { id: created.id, input: { idDatacenterProvider: p, region: 'r', notes: 'n' } })

    const blanks = await gql(service, authorization, UPDATE, {
      id: created.id,
      input: { region: '  ', notes: '  ' }
    })

    expect(blanks.data?.['updateDatacenter']).toMatchObject({ providerName: `${PREFIX}p`, region: null, notes: null })
  })

  it('accepts an update that names nothing', async () => {
    const created = (await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Empty`, region: 'r' } })).data?.[
      'createDatacenter'
    ] as { id: string; name: string }
    const answer = await gql(service, authorization, UPDATE, { id: created.id, input: {} })

    expect(answer.data?.['updateDatacenter']).toMatchObject({ id: created.id, name: created.name })
  })

  it('refuses a name that is taken, on a create and on an update, with CONFLICT', async () => {
    await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Taken`, region: 'r' } })

    const second = (await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Second`, region: 'r' } })).data?.[
      'createDatacenter'
    ] as { id: string }

    expect(codesOf(await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Taken`, region: 'r' } }))).toEqual([
      'CONFLICT'
    ])
    expect(codesOf(await gql(service, authorization, UPDATE, { id: second.id, input: { name: `${PREFIX}Taken` } }))).toEqual([
      'CONFLICT'
    ])
    expect(service.reported).toEqual([])
  })

  it('answers NOT_FOUND for an id that names no datacenter and for text that is no id', async () => {
    const missing = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'

    for (const id of [missing, 'not-an-id']) {
      expect(codesOf(await gql(service, authorization, GET, { id }))).toEqual(['NOT_FOUND'])
      expect(codesOf(await gql(service, authorization, UPDATE, { id, input: {} }))).toEqual(['NOT_FOUND'])
      expect(codesOf(await gql(service, authorization, DELETE, { id }))).toEqual(['NOT_FOUND'])
    }
  })

  it('deletes a datacenter, and answers CONFLICT while a node of an instance is in it', async () => {
    const ids = await seed([{ name: 'Free' }, { name: 'Used' }])
    const instance = await db
      .insertInto('dbInstance')
      .values({ engine: 'postgres', name: `${PREFIX}pg`, topology: 'standalone', environments: ['testing'] })
      .returning('id')
      .executeTakeFirstOrThrow()

    await db
      .insertInto('dbInstanceNode')
      .values({ idDbInstance: instance.id, idDatacenter: ids.get('Used') as string })
      .execute()

    expect(codesOf(await gql(service, authorization, DELETE, { id: ids.get('Used') }))).toEqual(['CONFLICT'])
    expect(await gql(service, authorization, DELETE, { id: ids.get('Free') })).toEqual({ data: { deleteDatacenter: true } })
    expect(
      await db
        .selectFrom('datacenter')
        .select('id')
        .where('id', '=', ids.get('Free') as string)
        .execute()
    ).toEqual([])
    expect(
      await db
        .selectFrom('datacenter')
        .select('id')
        .where('id', '=', ids.get('Used') as string)
        .execute()
    ).toHaveLength(1)
    expect(service.reported).toEqual([])
  })

  it('refuses what the schema or the rules refuse, with BAD_USER_INPUT, and stores nothing', async () => {
    const attempts = [
      { name: '   ' },
      { name: `${PREFIX}${'x'.repeat(100)}` },
      { name: `${PREFIX}Provider`, idDatacenterProvider: 'Hetzner' },
      { name: `${PREFIX}Region`, region: 'x'.repeat(101) },
      { name: `${PREFIX}Globe`, geoRegion: { ...GEO_REGION, latitude: 91 } }
    ]

    for (const input of attempts) {
      expect(codesOf(await gql(service, authorization, CREATE, { input }))).toEqual(['BAD_USER_INPUT'])
    }

    expect((await names({})).total).toBe(0)
  })
})

describe('datacenters', () => {
  it('lists by name, ignoring case, in either direction, with the total of all matches', async () => {
    await seed([{ name: 'bravo' }, { name: 'Alpha' }, { name: 'charlie' }, { name: 'Delta' }])

    expect(await names({})).toEqual({ names: ['Alpha', 'bravo', 'charlie', 'Delta'], total: 4 })
    expect(await names({ sort: { field: 'NAME', direction: 'DESC' } })).toEqual({
      names: ['Delta', 'charlie', 'bravo', 'Alpha'],
      total: 4
    })
  })

  it('pages, and a page past the end is empty with the total unchanged', async () => {
    await seed([{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }, { name: 'e' }])

    expect(await names({ limit: 2 })).toEqual({ names: ['a', 'b'], total: 5 })
    expect(await names({ limit: 2, offset: 2 })).toEqual({ names: ['c', 'd'], total: 5 })
    expect(await names({ limit: 2, offset: 4 })).toEqual({ names: ['e'], total: 5 })
    expect(await names({ limit: 2, offset: 10 })).toEqual({ names: [], total: 5 })
  })

  it.each([
    ['a limit of 0', { limit: 0 }],
    ['a limit over 100', { limit: 101 }],
    ['a negative offset', { offset: -1 }]
  ])('refuses %s with BAD_USER_INPUT', async (_label, variables) => {
    expect(codesOf(await gql(service, authorization, LIST, { search: PREFIX, ...variables }))).toEqual(['BAD_USER_INPUT'])
  })

  it('sorts by the dates, and breaks ties by id so that pages never repeat or skip a row', async () => {
    const same = new Date('2026-03-01T10:00:00Z')

    await seed([
      { name: 'one', createdAt: same, updatedAt: new Date('2026-05-01T10:00:00Z') },
      { name: 'two', createdAt: same, updatedAt: new Date('2026-04-01T10:00:00Z') },
      { name: 'three', createdAt: new Date('2026-02-01T10:00:00Z'), updatedAt: new Date('2026-06-01T10:00:00Z') }
    ])

    expect((await names({ sort: { field: 'CREATED_AT', direction: 'ASC' } })).names).toEqual(['three', 'one', 'two'])
    expect((await names({ sort: { field: 'CREATED_AT', direction: 'DESC' } })).names).toEqual(['two', 'one', 'three'])
    expect((await names({ sort: { field: 'UPDATED_AT', direction: 'ASC' } })).names).toEqual(['two', 'one', 'three'])
    expect((await names({ sort: { field: 'UPDATED_AT', direction: 'DESC' } })).names).toEqual(['three', 'one', 'two'])
  })

  it('searches the name, the provider and both regions anywhere in them, ignoring case, and counts only the matches', async () => {
    await seed([
      // `seed` prefixes a provider's name too, so a search for the prefix and a word finds it.
      { name: 'one', provider: 'Hetzner', region: 'fsn1' },
      { name: 'two', provider: 'OVH', region: `${PREFIX}gra` },
      { name: 'three', provider: 'me', region: 'rack 3' },
      { name: 'four', geoRegion: `${PREFIX}Frankfurt` }
    ])

    expect(await names({ search: `${PREFIX}FRANK` })).toEqual({ names: ['four'], total: 1 })
    expect(await names({ search: `${PREFIX}hetz` })).toEqual({ names: ['one'], total: 1 })
    expect(await names({ search: `${PREFIX}GRA` })).toEqual({ names: ['two'], total: 1 })
    expect(await names({ search: `  ${PREFIX}THR  ` })).toEqual({ names: ['three'], total: 1 })
    expect(await names({ search: `${PREFIX}o` })).toEqual({ names: ['one', 'two'], total: 2 })
    // a blank search is no search: every datacenter matches, this file's three and whatever other runs left
    expect((await names({ search: '   ', limit: 100 })).total).toBeGreaterThanOrEqual(4)
  })

  it('matches %, _ and \\ in a search as themselves, never as wildcards', async () => {
    await seed([
      { name: '100%' },
      { name: '100x' },
      { name: 'a_b' },
      { name: 'axb' },
      { name: 'back\\slash' },
      { name: 'backXslash' }
    ])

    expect((await names({ search: `${PREFIX}100%` })).names).toEqual(['100%'])
    expect((await names({ search: `${PREFIX}a_b` })).names).toEqual(['a_b'])
    expect((await names({ search: `${PREFIX}back\\slash` })).names).toEqual(['back\\slash'])
    expect((await names({ search: `${PREFIX}100` })).names).toEqual(['100%', '100x'])
  })

  it('shows every field of a datacenter in a list as the datacenter itself shows it', async () => {
    const created = (
      await gql(service, authorization, CREATE, {
        input: { name: `${PREFIX}Full`, idDatacenterProvider: await providerId('p'), region: 'r', notes: 'n' }
      })
    ).data?.['createDatacenter'] as Record<string, unknown>
    const answer = await gql(
      service,
      authorization,
      `query ($search: String) { datacenters(search: $search) { total items { ${FIELDS} } } }`,
      { search: `${PREFIX}Full` }
    )

    expect(answer.data).toEqual({ datacenters: { total: 1, items: [created] } })
  })

  it('refuses a search over 200 characters with BAD_USER_INPUT', async () => {
    expect(codesOf(await gql(service, authorization, LIST, { search: 'x'.repeat(201) }))).toEqual(['BAD_USER_INPUT'])
  })
})

describe('the sort of datacenters', () => {
  const by = async (sort: unknown) => (await names({ sort })).names
  const key = (field: string, direction = 'ASC') => ({ field, direction })

  /** Made in this order, so their ids ascend in it. */
  async function placed() {
    await seed([
      { name: 'delta', region: 'eu' },
      { name: 'alfa', provider: 'Ovh', region: 'North' },
      { name: 'echo', provider: 'aruba', region: 'south' },
      { name: 'bravo' },
      { name: 'charlie', provider: 'Ovh', region: 'east' }
    ])
  }

  it('orders by the provider ignoring case, none last in both directions, ties by id in that direction', async () => {
    await placed()

    expect(await by([key('PROVIDER')])).toEqual(['echo', 'alfa', 'charlie', 'delta', 'bravo'])
    expect(await by([key('PROVIDER', 'DESC')])).toEqual(['charlie', 'alfa', 'echo', 'bravo', 'delta'])
  })

  it('orders by the region ignoring case, none last in both directions', async () => {
    await placed()

    expect(await by([key('REGION')])).toEqual(['charlie', 'delta', 'alfa', 'echo', 'bravo'])
    expect(await by([key('REGION', 'DESC')])).toEqual(['echo', 'alfa', 'delta', 'charlie', 'bravo'])
  })

  it('applies several keys in order, each in its own direction', async () => {
    await placed()

    expect(await by([key('PROVIDER'), key('REGION')])).toEqual(['echo', 'charlie', 'alfa', 'delta', 'bravo'])
    expect(await by([key('PROVIDER', 'DESC'), key('NAME')])).toEqual(['alfa', 'charlie', 'echo', 'bravo', 'delta'])
  })

  it.each([
    ['null', null],
    ['empty', []]
  ])('orders by name with a %s sort', async (_label, sort) => {
    await placed()

    expect(await by(sort)).toEqual(['alfa', 'bravo', 'charlie', 'delta', 'echo'])
  })

  it('refuses a field named twice with BAD_USER_INPUT', async () => {
    const answer = await gql(service, authorization, LIST, { sort: [key('REGION'), key('REGION')] })

    expect(codesOf(answer)).toEqual(['BAD_USER_INPUT'])
  })
})

describe('the sort of datacenters by GEO Region', () => {
  it('orders by the name of the place ignoring case, none last', async () => {
    await seed([
      { name: 'z', geoRegion: 'berlin' },
      { name: 'y', geoRegion: 'Aosta' },
      { name: 'x', region: 'r' }
    ])

    expect((await names({ sort: { field: 'GEO_REGION', direction: 'ASC' } })).names).toEqual(['y', 'z', 'x'])
  })
})

describe('geoRegionSearch', () => {
  it('answers what OpenStreetMap knows, and sends no second search within the second', async () => {
    const query = '{ geoRegionSearch(query: "Falkenstein") { name latitude longitude } }'

    expect(await gql(service, authorization, query)).toEqual({ data: { geoRegionSearch: [GEO_REGION] } })
    expect(codesOf(await gql(service, authorization, query))).toEqual(['RATE_LIMITED'])
    expect(searched).toEqual(['Falkenstein'])
  })
})

describe('the datacenter map', () => {
  useEmptyAdminTable(() => db)

  const MAP = `{ datacenterMap { view { latitude longitude zoom }
    locations { id name idDatacenterProvider providerName providerColor geoRegion { name latitude longitude } servers } } }`
  const SAVE = 'mutation ($view: DatacenterMapViewInput!) { saveDatacenterMapView(view: $view) }'

  interface Shown {
    view: unknown
    locations: { id: string; name: string }[]
  }

  const map = async () => (await gql(service, authorization, MAP)).data?.['datacenterMap'] as Shown

  it('shows the datacenters that have a GEO Region with their servers, and no other', async () => {
    const ids = await seed([
      { name: 'Mapped', provider: 'p' },
      { name: 'Unmapped', region: 'r' }
    ])
    const mapped = ids.get('Mapped') as string
    const p = await providerId('p')

    await db.updateTable('datacenterProvider').set({ color: '#ff0000' }).where('id', '=', p).execute()

    await db
      .insertInto('server')
      .values([
        { idDatacenter: mapped, name: 'db1' },
        { idDatacenter: mapped, name: 'App1' }
      ])
      .execute()

    try {
      const mine = (await map()).locations.filter((location) => location.name.startsWith(PREFIX))

      expect(mine).toEqual([
        {
          id: mapped,
          name: `${PREFIX}Mapped`,
          idDatacenterProvider: p,
          providerName: `${PREFIX}p`,
          providerColor: '#ff0000',
          geoRegion: GEO_REGION,
          servers: ['App1', 'db1']
        }
      ])
    } finally {
      await db.deleteFrom('server').where('idDatacenter', '=', mapped).execute()
    }
  })

  it('has no view at first, then keeps the last one saved', async () => {
    await db.insertInto('admin').values({ email: 'admin@example.test', passwordHash: 'x' }).execute()

    expect((await map()).view).toBeNull()

    for (const view of [
      { latitude: 45.4642, longitude: 9.19, zoom: 6 },
      { latitude: -33.8688, longitude: 151.2093, zoom: 11 }
    ]) {
      expect(await gql(service, authorization, SAVE, { view })).toEqual({ data: { saveDatacenterMapView: true } })
      expect((await map()).view).toEqual(view)
    }

    expect(service.reported).toEqual([])
  })

  it('keeps a view for each datacenter, until its place changes', async () => {
    const ids = await seed([{ name: 'Own view' }, { name: 'Other view' }])
    const own = ids.get('Own view') as string
    const other = ids.get('Other view') as string
    const save = 'mutation ($id: ID!, $view: DatacenterMapViewInput!) { saveDatacenterDetailMapView(id: $id, view: $view) }'
    const read = 'query ($id: ID!) { datacenter(id: $id) { mapView { latitude longitude zoom } updatedAt } }'
    const seen = async (id: string) =>
      (await gql(service, authorization, read, { id })).data?.['datacenter'] as { mapView: unknown; updatedAt: string }
    const before = await seen(own)
    const view = { latitude: 45.4642, longitude: 9.19, zoom: 6 }

    expect(before.mapView).toBeNull()

    for (const zoom of [6, 11]) {
      expect(await gql(service, authorization, save, { id: own, view: { ...view, zoom } })).toEqual({
        data: { saveDatacenterDetailMapView: true }
      })
    }

    // Saving a view does not change when the datacenter was changed.
    expect(await seen(own)).toEqual({ mapView: { ...view, zoom: 11 }, updatedAt: before.updatedAt })
    expect((await seen(other)).mapView).toBeNull()

    await gql(service, authorization, UPDATE, { id: own, input: { geoRegion: { ...GEO_REGION, latitude: 48 } } })

    expect((await seen(own)).mapView).toBeNull()
    expect(service.reported).toEqual([])
  })
})
