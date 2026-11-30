import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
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

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService()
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
}

const FIELDS = 'id name provider region notes createdAt updatedAt'
const CREATE = `mutation ($input: DatacenterInput!) { createDatacenter(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: DatacenterUpdateInput!) { updateDatacenter(id: $id, input: $input) { ${FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteDatacenter(id: $id) }'
const GET = `query ($id: ID!) { datacenter(id: $id) { ${FIELDS} } }`
const LIST = `query ($search: String, $sort: [DatacenterSort!], $limit: Int, $offset: Int) {
  datacenters(search: $search, sort: $sort, limit: $limit, offset: $offset) { total items { id name provider region } }
}`

/** Inserts datacenters straight into the table (a list test needs many, and the dates it chooses). Answers their ids by name. */
async function seed(rows: { name: string; provider?: string; region?: string; createdAt?: Date; updatedAt?: Date }[]) {
  const inserted = await db
    .insertInto('datacenter')
    .values(rows.map((row) => ({ ...row, name: `${PREFIX}${row.name}` })))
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
    const created = await gql(service, authorization, CREATE, {
      input: { name: `  ${PREFIX}FSN1  `, provider: ' Hetzner ', region: ' fsn1 ', notes: ' main rack ' }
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
      provider: 'Hetzner',
      region: 'fsn1',
      notes: 'main rack',
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString()
    })
    expect(await gql(service, authorization, GET, { id: row.id })).toEqual({ data: { datacenter } })
  })

  it('creates a datacenter with a name and nothing else', async () => {
    const answer = await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Bare`, provider: '  ', notes: null } })

    expect(answer.data?.['createDatacenter']).toMatchObject({ name: `${PREFIX}Bare`, provider: null, region: null, notes: null })
  })

  it('updates only what the input names, and moves updatedAt', async () => {
    const created = (
      await gql(service, authorization, CREATE, {
        input: { name: `${PREFIX}Home`, provider: 'me', region: 'rack 3', notes: 'n' }
      })
    ).data?.['createDatacenter'] as { id: string; updatedAt: string }

    const renamed = await gql(service, authorization, UPDATE, { id: created.id, input: { name: `${PREFIX}Home lab` } })
    const after = renamed.data?.['updateDatacenter'] as Record<string, string>

    expect(after).toMatchObject({ name: `${PREFIX}Home lab`, provider: 'me', region: 'rack 3', notes: 'n' })
    expect(new Date(after['updatedAt'] as string).getTime()).toBeGreaterThan(new Date(created.updatedAt).getTime())
  })

  it('clears the provider, the region and the notes with null or a blank text', async () => {
    const created = (
      await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Clear`, provider: 'p', region: 'r', notes: 'n' } })
    ).data?.['createDatacenter'] as { id: string }

    const nulls = await gql(service, authorization, UPDATE, {
      id: created.id,
      input: { provider: null, region: null, notes: null }
    })

    expect(nulls.data?.['updateDatacenter']).toMatchObject({ provider: null, region: null, notes: null })

    await gql(service, authorization, UPDATE, { id: created.id, input: { provider: 'p', region: 'r', notes: 'n' } })

    const blanks = await gql(service, authorization, UPDATE, {
      id: created.id,
      input: { provider: '  ', region: '  ', notes: '  ' }
    })

    expect(blanks.data?.['updateDatacenter']).toMatchObject({ provider: null, region: null, notes: null })
  })

  it('accepts an update that names nothing', async () => {
    const created = (await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Empty` } })).data?.[
      'createDatacenter'
    ] as { id: string; name: string }
    const answer = await gql(service, authorization, UPDATE, { id: created.id, input: {} })

    expect(answer.data?.['updateDatacenter']).toMatchObject({ id: created.id, name: created.name })
  })

  it('refuses a name that is taken, on a create and on an update, with CONFLICT', async () => {
    await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Taken` } })

    const second = (await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Second` } })).data?.[
      'createDatacenter'
    ] as { id: string }

    expect(codesOf(await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Taken` } }))).toEqual(['CONFLICT'])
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
      .values({ idDbInstance: instance.id, idDatacenter: ids.get('Used') as string, host: 'db1.example.test', port: 5432 })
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
      { name: `${PREFIX}Provider`, provider: 'x'.repeat(101) },
      { name: `${PREFIX}Region`, region: 'x'.repeat(101) }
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

  it('searches the name, the provider and the region anywhere in them, ignoring case, and counts only the matches', async () => {
    await seed([
      { name: 'one', provider: `${PREFIX}Hetzner`, region: 'fsn1' },
      { name: 'two', provider: `${PREFIX}OVH`, region: `${PREFIX}gra` },
      { name: 'three', provider: 'me', region: 'rack 3' }
    ])

    expect(await names({ search: `${PREFIX}hetz` })).toEqual({ names: ['one'], total: 1 })
    expect(await names({ search: `${PREFIX}GRA` })).toEqual({ names: ['two'], total: 1 })
    expect(await names({ search: `  ${PREFIX}THR  ` })).toEqual({ names: ['three'], total: 1 })
    expect(await names({ search: `${PREFIX}o` })).toEqual({ names: ['one', 'two'], total: 2 })
    // a blank search is no search: every datacenter matches, this file's three and whatever other runs left
    expect((await names({ search: '   ', limit: 100 })).total).toBeGreaterThanOrEqual(3)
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
        input: { name: `${PREFIX}Full`, provider: 'p', region: 'r', notes: 'n' }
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
      { name: 'charlie', provider: 'ovh', region: 'east' }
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
