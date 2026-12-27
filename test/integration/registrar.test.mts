import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix, pngBytes } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The registrar operations against the real thing: PostgreSQL as `qpanel_test_app` (the real SQL, the real constraints, the real
 * `ILIKE`) and the Redis cluster as `qpanel_dev` (the session). Every row carries this file's run prefix in its name, a test reads
 * only what carries it and deletes what it made, and a row a killed mutant left is another prefix's. Never the `admin` row.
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

/** Deletes what this file made: the domains that name its registrars and clients first (their foreign keys restrict). */
async function clean() {
  const registrars = await db.selectFrom('registrar').select('id').where('name', 'like', `${PREFIX}%`).execute()

  if (registrars.length > 0) {
    await db
      .deleteFrom('domain')
      .where(
        'idRegistrar',
        'in',
        registrars.map((row) => row.id)
      )
      .execute()
  }

  await db.deleteFrom('client').where('legalName', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('registrar').where('name', 'like', `${PREFIX}%`).execute()
}

const FIELDS = 'id name websiteUrl iconDataUrl createdAt updatedAt'
const CREATE = `mutation ($input: RegistrarInput!) { createRegistrar(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: RegistrarUpdateInput!) { updateRegistrar(id: $id, input: $input) { ${FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteRegistrar(id: $id) }'
const GET = `query ($id: ID!) { registrar(id: $id) { ${FIELDS} } }`
const LIST = `query ($search: String, $sort: [RegistrarSort!], $limit: Int, $offset: Int) {
  registrars(search: $search, sort: $sort, limit: $limit, offset: $offset) { total items { id name websiteUrl } }
}`

const png = pngBytes()

function pngIcon(bytes = png) {
  return { mime: 'image/png', base64: bytes.toString('base64') }
}

/** Inserts registrars straight into the table (a list test needs many, and the dates it chooses). Answers their ids by name. */
async function seed(rows: { name: string; websiteUrl?: string; createdAt?: Date; updatedAt?: Date }[]) {
  const inserted = await db
    .insertInto('registrar')
    .values(rows.map((row) => ({ ...row, name: `${PREFIX}${row.name}` })))
    .returning(['id', 'name'])
    .execute()

  return new Map(inserted.map((row) => [row.name.slice(PREFIX.length), row.id]))
}

async function names(variables: Record<string, unknown>): Promise<{ names: string[]; total: unknown }> {
  const answer = await gql(service, authorization, LIST, { search: PREFIX, ...variables })
  const page = answer.data?.['registrars'] as { total: number; items: { name: string }[] }

  return { names: page.items.map((item) => item.name.slice(PREFIX.length)), total: page.total }
}

describe('createRegistrar, registrar, updateRegistrar, deleteRegistrar', () => {
  it('creates a registrar with an icon, reads it back, and stores the bytes as they are', async () => {
    const created = await gql(service, authorization, CREATE, {
      input: { name: `  ${PREFIX}OVH  `, websiteUrl: ' https://www.ovh.it/ ', icon: pngIcon() }
    })
    const registrar = created.data?.['createRegistrar'] as Record<string, string>
    const row = await db
      .selectFrom('registrar')
      .selectAll()
      .where('id', '=', registrar['id'] as string)
      .executeTakeFirstOrThrow()

    expect(created.errors).toBeUndefined()
    expect(registrar).toEqual({
      id: row.id,
      name: `${PREFIX}OVH`,
      websiteUrl: 'https://www.ovh.it/',
      iconDataUrl: `data:image/png;base64,${png.toString('base64')}`,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString()
    })
    expect(row.iconMime).toBe('image/png')
    expect(row.iconBytes?.equals(png)).toBe(true)
    expect(await gql(service, authorization, GET, { id: row.id })).toEqual({ data: { registrar } })
  })

  it('creates a registrar with a name and nothing else', async () => {
    const answer = await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Bare` } })

    expect(answer.data?.['createRegistrar']).toMatchObject({ name: `${PREFIX}Bare`, websiteUrl: null, iconDataUrl: null })
  })

  it('stores an SVG icon and answers it as it was sent', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')
    const created = await gql(service, authorization, CREATE, {
      input: { name: `${PREFIX}Vector`, icon: { mime: 'image/svg+xml', base64: svg } }
    })

    expect(created.data?.['createRegistrar']).toMatchObject({ iconDataUrl: `data:image/svg+xml;base64,${svg}` })
  })

  it('updates only what the input names, and moves updatedAt', async () => {
    const created = (
      await gql(service, authorization, CREATE, {
        input: { name: `${PREFIX}Aruba`, websiteUrl: 'https://aruba.it', icon: pngIcon() }
      })
    ).data?.['createRegistrar'] as { id: string; updatedAt: string }

    const renamed = await gql(service, authorization, UPDATE, { id: created.id, input: { name: `${PREFIX}Aruba SpA` } })
    const after = renamed.data?.['updateRegistrar'] as Record<string, string>

    expect(after).toMatchObject({ name: `${PREFIX}Aruba SpA`, websiteUrl: 'https://aruba.it' })
    expect(after['iconDataUrl']).toBe(`data:image/png;base64,${png.toString('base64')}`)
    expect(new Date(after['updatedAt'] as string).getTime()).toBeGreaterThan(new Date(created.updatedAt).getTime())
  })

  it('clears the website with null or blank, removes the icon with null, and replaces it with a new one', async () => {
    const created = (
      await gql(service, authorization, CREATE, {
        input: { name: `${PREFIX}Gandi`, websiteUrl: 'https://gandi.net', icon: pngIcon() }
      })
    ).data?.['createRegistrar'] as { id: string }
    const other = pngBytes(40)

    const replaced = await gql(service, authorization, UPDATE, { id: created.id, input: { icon: pngIcon(other) } })

    expect(replaced.data?.['updateRegistrar']).toMatchObject({
      iconDataUrl: `data:image/png;base64,${other.toString('base64')}`
    })

    const cleared = await gql(service, authorization, UPDATE, { id: created.id, input: { websiteUrl: null, icon: null } })

    expect(cleared.data?.['updateRegistrar']).toMatchObject({ websiteUrl: null, iconDataUrl: null })

    const row = await db.selectFrom('registrar').selectAll().where('id', '=', created.id).executeTakeFirstOrThrow()

    expect([row.iconMime, row.iconBytes]).toEqual([null, null])

    await gql(service, authorization, UPDATE, { id: created.id, input: { websiteUrl: 'https://gandi.net' } })

    const blank = await gql(service, authorization, UPDATE, { id: created.id, input: { websiteUrl: '   ' } })

    expect(blank.data?.['updateRegistrar']).toMatchObject({ websiteUrl: null })
  })

  it('accepts an update that names nothing', async () => {
    const created = (await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Empty` } })).data?.[
      'createRegistrar'
    ] as { id: string; name: string }
    const answer = await gql(service, authorization, UPDATE, { id: created.id, input: {} })

    expect(answer.data?.['updateRegistrar']).toMatchObject({ id: created.id, name: created.name })
  })

  it('refuses a name that is taken, on a create and on an update, with CONFLICT', async () => {
    await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Taken` } })

    const second = (await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Second` } })).data?.[
      'createRegistrar'
    ] as { id: string }

    expect(codesOf(await gql(service, authorization, CREATE, { input: { name: `${PREFIX}Taken` } }))).toEqual(['CONFLICT'])
    expect(codesOf(await gql(service, authorization, UPDATE, { id: second.id, input: { name: `${PREFIX}Taken` } }))).toEqual([
      'CONFLICT'
    ])
    expect(service.reported).toEqual([])
  })

  it('answers NOT_FOUND for an id that names no registrar and for text that is no id', async () => {
    const missing = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'

    for (const id of [missing, 'not-an-id']) {
      expect(codesOf(await gql(service, authorization, GET, { id }))).toEqual(['NOT_FOUND'])
      expect(codesOf(await gql(service, authorization, UPDATE, { id, input: {} }))).toEqual(['NOT_FOUND'])
      expect(codesOf(await gql(service, authorization, DELETE, { id }))).toEqual(['NOT_FOUND'])
    }
  })

  it('deletes a registrar, and answers CONFLICT while a domain still names it', async () => {
    const ids = await seed([{ name: 'Free' }, { name: 'Used' }])
    const client = await db
      .insertInto('client')
      .values({ legalName: `${PREFIX}Client` })
      .returning('id')
      .executeTakeFirstOrThrow()

    await db
      .insertInto('domain')
      .values({
        name: `${PREFIX}example.test`,
        idRegistrar: ids.get('Used') as string,
        idClient: client.id,
        expiresOn: '2030-01-01',
        priceCents: 1500
      })
      .execute()

    expect(codesOf(await gql(service, authorization, DELETE, { id: ids.get('Used') }))).toEqual(['CONFLICT'])
    expect(await gql(service, authorization, DELETE, { id: ids.get('Free') })).toEqual({ data: { deleteRegistrar: true } })
    expect(
      await db
        .selectFrom('registrar')
        .select('id')
        .where('id', '=', ids.get('Free') as string)
        .execute()
    ).toEqual([])
    expect(
      await db
        .selectFrom('registrar')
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
      { name: `${PREFIX}Bad site`, websiteUrl: 'javascript:alert(1)' },
      { name: `${PREFIX}Bad icon`, icon: { mime: 'image/svg+xml', base64: Buffer.from('<html/>').toString('base64') } },
      { name: `${PREFIX}Wrong bytes`, icon: { mime: 'image/png', base64: Buffer.from('GIF89a......').toString('base64') } }
    ]

    for (const input of attempts) {
      expect(codesOf(await gql(service, authorization, CREATE, { input }))).toEqual(['BAD_USER_INPUT'])
    }

    expect((await names({})).total).toBe(0)
  })
})

describe('registrars', () => {
  it('lists by name, ignoring case, in either direction, with the total of all matches', async () => {
    await seed([{ name: 'bravo' }, { name: 'Alpha' }, { name: 'charlie' }, { name: 'Delta' }])

    expect(await names({})).toEqual({ names: ['Alpha', 'bravo', 'charlie', 'Delta'], total: 4 })
    expect(await names({ sort: { field: 'NAME', direction: 'DESC' } })).toEqual({
      names: ['Delta', 'charlie', 'bravo', 'Alpha'],
      total: 4
    })
    expect(await names({ sort: { field: 'NAME' } })).toEqual({ names: ['Alpha', 'bravo', 'charlie', 'Delta'], total: 4 })
  })

  it('pages, and a page past the end is empty with the total unchanged', async () => {
    await seed([{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }, { name: 'e' }])

    expect(await names({ limit: 2 })).toEqual({ names: ['a', 'b'], total: 5 })
    expect(await names({ limit: 2, offset: 2 })).toEqual({ names: ['c', 'd'], total: 5 })
    expect(await names({ limit: 2, offset: 4 })).toEqual({ names: ['e'], total: 5 })
    expect(await names({ limit: 2, offset: 10 })).toEqual({ names: [], total: 5 })
    expect(await names({ limit: null, offset: null })).toEqual({ names: ['a', 'b', 'c', 'd', 'e'], total: 5 })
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

    const pages = [
      ...(await names({ sort: { field: 'CREATED_AT', direction: 'DESC' }, limit: 1, offset: 0 })).names,
      ...(await names({ sort: { field: 'CREATED_AT', direction: 'DESC' }, limit: 1, offset: 1 })).names,
      ...(await names({ sort: { field: 'CREATED_AT', direction: 'DESC' }, limit: 1, offset: 2 })).names
    ]

    expect(pages).toEqual(['two', 'one', 'three'])
  })

  it('searches the name and the website anywhere in them, ignoring case, and counts only the matches', async () => {
    await seed([
      { name: 'Aruba', websiteUrl: `https://${PREFIX}www.aruba.it` },
      { name: 'OVHcloud', websiteUrl: `https://${PREFIX}www.ovh.com` },
      { name: 'Register', websiteUrl: `https://${PREFIX}register.example` }
    ])

    expect(await names({ search: `${PREFIX}arub` })).toEqual({ names: ['Aruba'], total: 1 })
    expect(await names({ search: `${PREFIX}ovh` })).toEqual({ names: ['OVHcloud'], total: 1 })
    expect(await names({ search: `${PREFIX}REGISTER.EXAMPLE` })).toEqual({ names: ['Register'], total: 1 })
    expect(await names({ search: `  ${PREFIX}ARUBA  ` })).toEqual({ names: ['Aruba'], total: 1 })
    expect(await names({ search: `https://${PREFIX}www` })).toEqual({ names: ['Aruba', 'OVHcloud'], total: 2 })
    // a blank search is no search: every registrar matches, this file's three and whatever other runs left
    expect((await names({ search: '   ', limit: 100 })).total).toBeGreaterThanOrEqual(3)
  })

  it('shows every field of a registrar in a list as the registrar itself shows it', async () => {
    const created = (
      await gql(service, authorization, CREATE, {
        input: { name: `${PREFIX}Full`, websiteUrl: 'https://full.example', icon: pngIcon() }
      })
    ).data?.['createRegistrar'] as Record<string, unknown>
    const answer = await gql(
      service,
      authorization,
      `query ($search: String) { registrars(search: $search) { total items { ${FIELDS} } } }`,
      { search: `${PREFIX}Full` }
    )

    expect(answer.data).toEqual({ registrars: { total: 1, items: [created] } })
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

  it('refuses a search over 200 characters with BAD_USER_INPUT', async () => {
    expect(codesOf(await gql(service, authorization, LIST, { search: 'x'.repeat(201) }))).toEqual(['BAD_USER_INPUT'])
  })
})

describe('the sort of registrars', () => {
  const by = async (sort: unknown) => (await names({ sort })).names
  const key = (field: string, direction = 'ASC') => ({ field, direction })

  /** Made in this order, so their ids ascend in it. */
  async function websites() {
    await seed([
      { name: 'delta' },
      { name: 'alfa', websiteUrl: 'https://B.example' },
      { name: 'echo', websiteUrl: 'https://a.example' },
      { name: 'bravo' },
      { name: 'charlie', websiteUrl: 'https://b.example' }
    ])
  }

  it('orders by the website ignoring case, a registrar with none last in both directions, ties by id in that direction', async () => {
    await websites()

    expect(await by([key('WEBSITE_URL')])).toEqual(['echo', 'alfa', 'charlie', 'delta', 'bravo'])
    expect(await by([key('WEBSITE_URL', 'DESC')])).toEqual(['charlie', 'alfa', 'echo', 'bravo', 'delta'])
  })

  it('applies several keys in order, each in its own direction', async () => {
    await websites()

    expect(await by([key('WEBSITE_URL'), key('NAME', 'DESC')])).toEqual(['echo', 'charlie', 'alfa', 'delta', 'bravo'])
    expect(await by([key('WEBSITE_URL', 'DESC'), key('NAME')])).toEqual(['alfa', 'charlie', 'echo', 'bravo', 'delta'])
  })

  it('pages through an order of several keys without repeating or skipping a row', async () => {
    await websites()

    const sort = [key('WEBSITE_URL'), key('NAME', 'DESC')]
    const pages: string[] = []

    for (const offset of [0, 2, 4]) pages.push(...(await names({ sort, limit: 2, offset })).names)

    expect(pages).toEqual(await by(sort))
  })

  it.each([
    ['null', null],
    ['empty', []]
  ])('orders by name with a %s sort', async (_label, sort) => {
    await websites()

    expect(await by(sort)).toEqual(['alfa', 'bravo', 'charlie', 'delta', 'echo'])
  })

  it('refuses a field named twice with BAD_USER_INPUT', async () => {
    const answer = await gql(service, authorization, LIST, { sort: [key('NAME'), key('NAME', 'DESC')] })

    expect(codesOf(answer)).toEqual(['BAD_USER_INPUT'])
  })
})
