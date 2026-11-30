import type { Database } from '@thedoctorweb_agency/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The client and client-note operations against the real thing: PostgreSQL as `qpanel_test_app` (the real SQL and constraints, the
 * cascade of the notes, the restrict of the domains) and the Redis cluster as `qpanel_dev` (the session). Every row carries this
 * file's run prefix in its legal name; a test reads only what carries it and deletes what it made. Never the `admin` row.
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

/** Deletes what this file made. A client's notes go with it; the domains that name it or its registrar go first. */
async function clean() {
  const clients = await db.selectFrom('client').select('id').where('legalName', 'like', `${PREFIX}%`).execute()

  if (clients.length > 0) {
    await db
      .deleteFrom('domain')
      .where(
        'idClient',
        'in',
        clients.map((row) => row.id)
      )
      .execute()
  }

  await db.deleteFrom('client').where('legalName', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('registrar').where('name', 'like', `${PREFIX}%`).execute()
}

const FIELDS = `id legalName tradingName vatNumber taxCode addressLine postalCode city province countryCode email phone pec sdiCode
  billingEmail billingAddressLine billingPostalCode billingCity billingProvince billingCountryCode iban contactName contactPhone
  contactEmail archivedAt createdAt updatedAt`
const CREATE = `mutation ($input: ClientInput!) { createClient(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: ClientUpdateInput!) { updateClient(id: $id, input: $input) { ${FIELDS} } }`
const ARCHIVE = 'mutation ($id: ID!) { archiveClient(id: $id) { id archivedAt updatedAt } }'
const UNARCHIVE = 'mutation ($id: ID!) { unarchiveClient(id: $id) { id archivedAt } }'
const DELETE = 'mutation ($id: ID!) { deleteClient(id: $id) }'
const GET = `query ($id: ID!) { client(id: $id) { ${FIELDS} notes { id idClient body createdAt updatedAt } } }`
const LIST = `query ($search: String, $sort: [ClientSort!], $limit: Int, $offset: Int, $includeArchived: Boolean) {
  clients(search: $search, sort: $sort, limit: $limit, offset: $offset, includeArchived: $includeArchived) {
    total items { id legalName archivedAt }
  }
}`
const ADD_NOTE =
  'mutation ($idClient: ID!, $body: String!) { addClientNote(idClient: $idClient, body: $body) { id idClient body createdAt updatedAt } }'
const UPDATE_NOTE =
  'mutation ($id: ID!, $body: String!) { updateClientNote(id: $id, body: $body) { id idClient body createdAt updatedAt } }'
const DELETE_NOTE = 'mutation ($id: ID!) { deleteClientNote(id: $id) }'

const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'

/** A client, made through the service. Answers its id. */
async function create(name: string, input: Record<string, unknown> = {}): Promise<string> {
  const answer = await gql(service, authorization, CREATE, { input: { legalName: `${PREFIX}${name}`, ...input } })

  return (answer.data?.['createClient'] as { id: string }).id
}

/** Inserts clients straight into the table: a list test needs many, with the values and dates it chooses. */
async function seed(
  rows: {
    name: string
    tradingName?: string
    city?: string
    email?: string
    createdAt?: Date
    updatedAt?: Date
    archivedAt?: Date
  }[]
) {
  const inserted = await db
    .insertInto('client')
    .values(rows.map(({ name, ...row }) => ({ ...row, legalName: `${PREFIX}${name}` })))
    .returning(['id', 'legalName'])
    .execute()

  return new Map(inserted.map((row) => [row.legalName.slice(PREFIX.length), row.id]))
}

async function names(variables: Record<string, unknown>): Promise<{ names: string[]; total: unknown }> {
  const answer = await gql(service, authorization, LIST, { search: PREFIX, ...variables })
  const page = answer.data?.['clients'] as { total: number; items: { legalName: string }[] }

  return { names: page.items.map((item) => item.legalName.slice(PREFIX.length)), total: page.total }
}

describe('createClient, client, updateClient', () => {
  it('creates a client from its legal name alone, with every other field empty and not archived', async () => {
    const answer = await gql(service, authorization, CREATE, { input: { legalName: `  ${PREFIX}Bare  ` } })
    const client = answer.data?.['createClient'] as Record<string, unknown>

    expect(answer.errors).toBeUndefined()
    expect(client).toMatchObject({ legalName: `${PREFIX}Bare`, archivedAt: null })
    expect(typeof client['id']).toBe('string')

    for (const [field, value] of Object.entries(client)) {
      if (!['id', 'legalName', 'createdAt', 'updatedAt'].includes(field)) expect(value, field).toBeNull()
    }
  })

  it('stores every field the input names, normalised, and reads it back', async () => {
    const input = {
      legalName: `${PREFIX}Full Srl`,
      tradingName: '  Full  ',
      vatNumber: 'IT01234567890',
      taxCode: 'RSSMRA80A01H501U',
      addressLine: 'Via Roma 1',
      postalCode: '00100',
      city: 'Roma',
      province: 'RM',
      countryCode: 'it',
      email: ' Info@Full.Example ',
      phone: '+39 06 1234567',
      pec: 'full@pec.example',
      sdiCode: 'ABC1234',
      billingEmail: 'Billing@Full.Example',
      billingAddressLine: 'Via Milano 2',
      billingPostalCode: '20100',
      billingCity: 'Milano',
      billingProvince: 'MI',
      billingCountryCode: 'IT',
      iban: ' it60 x054 2811 1010 0000 0123 456 ',
      contactName: 'Mario Rossi',
      contactPhone: '+39 333 1234567',
      contactEmail: 'mario@full.example'
    }
    const created = (await gql(service, authorization, CREATE, { input })).data?.['createClient'] as Record<string, unknown>
    const row = await db
      .selectFrom('client')
      .selectAll()
      .where('id', '=', created['id'] as string)
      .executeTakeFirstOrThrow()

    expect(created).toEqual({
      ...input,
      id: row.id,
      tradingName: 'Full',
      countryCode: 'IT',
      email: 'info@full.example',
      billingEmail: 'billing@full.example',
      iban: 'IT60X0542811101000000123456',
      archivedAt: null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString()
    })
    expect(row.countryCode).toBe('IT')

    const read = (await gql(service, authorization, GET, { id: row.id })).data?.['client'] as Record<string, unknown>

    expect(read).toEqual({ ...created, notes: [] })
  })

  it('updates only what the input names; null and blank clear an optional field', async () => {
    const id = await create('Update', { tradingName: 'Old', city: 'Roma', email: 'old@example.test' })
    const before = (await gql(service, authorization, GET, { id })).data?.['client'] as { updatedAt: string }

    const answer = await gql(service, authorization, UPDATE, {
      id,
      input: { legalName: `${PREFIX}Update Srl`, tradingName: null, city: '   ', phone: '123' }
    })
    const after = answer.data?.['updateClient'] as Record<string, unknown>

    expect(after).toMatchObject({
      legalName: `${PREFIX}Update Srl`,
      tradingName: null,
      city: null,
      phone: '123',
      email: 'old@example.test'
    })
    expect(new Date(after['updatedAt'] as string).getTime()).toBeGreaterThan(new Date(before.updatedAt).getTime())
  })

  it('accepts an update that names nothing, and keeps the legal name', async () => {
    const id = await create('Nothing')
    const answer = await gql(service, authorization, UPDATE, { id, input: {} })

    expect(answer.data?.['updateClient']).toMatchObject({ id, legalName: `${PREFIX}Nothing` })
  })

  it('answers NOT_FOUND for an id that names no client and for text that is no id', async () => {
    for (const id of [MISSING, 'not-an-id']) {
      expect(codesOf(await gql(service, authorization, GET, { id }))).toEqual(['NOT_FOUND'])
      expect(codesOf(await gql(service, authorization, UPDATE, { id, input: {} }))).toEqual(['NOT_FOUND'])
      expect(codesOf(await gql(service, authorization, ARCHIVE, { id }))).toEqual(['NOT_FOUND'])
      expect(codesOf(await gql(service, authorization, UNARCHIVE, { id }))).toEqual(['NOT_FOUND'])
      expect(codesOf(await gql(service, authorization, DELETE, { id }))).toEqual(['NOT_FOUND'])
    }
  })

  it('refuses a bad field with BAD_USER_INPUT and writes nothing', async () => {
    const id = await create('Strict')
    const bad = [
      { legalName: '   ' },
      { legalName: null },
      { email: 'not-an-email' },
      { countryCode: 'ITA' },
      { iban: 'IT60X0542811101000000123457' },
      { city: 'x'.repeat(101) }
    ]

    for (const input of bad) {
      expect(codesOf(await gql(service, authorization, UPDATE, { id, input }))).toEqual(['BAD_USER_INPUT'])
    }

    expect(codesOf(await gql(service, authorization, CREATE, { input: { legalName: '' } }))).toEqual(['BAD_USER_INPUT'])
    expect(await db.selectFrom('client').select('id').where('legalName', 'like', `${PREFIX}%`).execute()).toHaveLength(1)
    expect((await gql(service, authorization, GET, { id })).data?.['client']).toMatchObject({
      legalName: `${PREFIX}Strict`,
      email: null
    })
  })
})

describe('archiveClient, unarchiveClient, deleteClient', () => {
  it('archives a client, keeps the first date when archived again, and unarchives it', async () => {
    const id = await create('Archive')

    const first = (await gql(service, authorization, ARCHIVE, { id })).data?.['archiveClient'] as { archivedAt: string }

    expect(typeof first.archivedAt).toBe('string')

    await new Promise((resolve) => setTimeout(resolve, 20))

    const again = (await gql(service, authorization, ARCHIVE, { id })).data?.['archiveClient'] as { archivedAt: string }

    expect(again.archivedAt).toBe(first.archivedAt)
    expect((await gql(service, authorization, UNARCHIVE, { id })).data).toEqual({ unarchiveClient: { id, archivedAt: null } })
    expect((await gql(service, authorization, GET, { id })).data?.['client']).toMatchObject({ archivedAt: null })
  })

  it('deletes a client and its notes', async () => {
    const id = await create('Delete')
    const note = (await gql(service, authorization, ADD_NOTE, { idClient: id, body: 'to go' })).data?.['addClientNote'] as {
      id: string
    }

    expect(await gql(service, authorization, DELETE, { id })).toEqual({ data: { deleteClient: true } })
    expect(codesOf(await gql(service, authorization, GET, { id }))).toEqual(['NOT_FOUND'])
    expect(await db.selectFrom('clientNote').select('id').where('id', '=', note.id).execute()).toEqual([])
  })

  it('answers CONFLICT for a client that holds a domain, and keeps it, with its notes', async () => {
    const id = await create('Holder')
    const registrar = await db
      .insertInto('registrar')
      .values({ name: `${PREFIX}Registrar` })
      .returning('id')
      .executeTakeFirstOrThrow()

    await db
      .insertInto('domain')
      .values({
        name: `${PREFIX}holder.test`,
        idRegistrar: registrar.id,
        idClient: id,
        expiresOn: '2030-01-01',
        priceCents: 1500
      })
      .execute()
    await gql(service, authorization, ADD_NOTE, { idClient: id, body: 'stays' })

    expect(codesOf(await gql(service, authorization, DELETE, { id }))).toEqual(['CONFLICT'])
    expect(((await gql(service, authorization, GET, { id })).data?.['client'] as { notes: unknown[] }).notes).toHaveLength(1)
    expect(service.reported).toEqual([])
  })
})

describe('clients', () => {
  it('lists active clients by legal name, ignoring case, either direction, with the total', async () => {
    await seed([{ name: 'bravo' }, { name: 'Alpha' }, { name: 'charlie' }])

    expect(await names({})).toEqual({ names: ['Alpha', 'bravo', 'charlie'], total: 3 })
    expect(await names({ sort: { field: 'LEGAL_NAME', direction: 'DESC' } })).toEqual({
      names: ['charlie', 'bravo', 'Alpha'],
      total: 3
    })
    expect(await names({ sort: { field: 'LEGAL_NAME' } })).toEqual({ names: ['Alpha', 'bravo', 'charlie'], total: 3 })
  })

  it('takes a blank search for no search at all', async () => {
    await seed([{ name: 'a' }, { name: 'b' }, { name: 'c' }])

    // whatever other runs left is in the table too: this file's three are among the matches
    const blank = await gql(service, authorization, LIST, { search: '   ', limit: 100, includeArchived: true })
    const noSearch = await gql(service, authorization, LIST, { limit: 100, includeArchived: true })

    for (const answer of [blank, noSearch]) {
      const page = answer.data?.['clients'] as { total: number }

      expect(page.total).toBeGreaterThanOrEqual(3)
    }
  })

  it('leaves archived clients out unless asked, in the page and in the total', async () => {
    await seed([{ name: 'a-active' }, { name: 'b-archived', archivedAt: new Date('2026-01-01T00:00:00Z') }])

    expect(await names({})).toEqual({ names: ['a-active'], total: 1 })
    expect(await names({ includeArchived: false })).toEqual({ names: ['a-active'], total: 1 })
    expect(await names({ includeArchived: null })).toEqual({ names: ['a-active'], total: 1 })
    expect(await names({ includeArchived: true })).toEqual({ names: ['a-active', 'b-archived'], total: 2 })
  })

  it('sorts by trading name, city and the dates, a missing value last in both directions', async () => {
    await seed([
      {
        name: 'one',
        tradingName: 'Zeta',
        city: 'torino',
        createdAt: new Date('2026-01-03T00:00:00Z'),
        updatedAt: new Date('2026-06-01T00:00:00Z')
      },
      {
        name: 'two',
        tradingName: 'alfa',
        city: 'Aosta',
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-05-01T00:00:00Z')
      },
      { name: 'three', createdAt: new Date('2026-01-02T00:00:00Z'), updatedAt: new Date('2026-04-01T00:00:00Z') }
    ])
    const by = async (field: string, direction: string) => (await names({ sort: { field, direction } })).names

    expect(await by('TRADING_NAME', 'ASC')).toEqual(['two', 'one', 'three'])
    expect(await by('TRADING_NAME', 'DESC')).toEqual(['one', 'two', 'three'])
    expect(await by('CITY', 'ASC')).toEqual(['two', 'one', 'three'])
    expect(await by('CITY', 'DESC')).toEqual(['one', 'two', 'three'])
    expect(await by('CREATED_AT', 'ASC')).toEqual(['two', 'three', 'one'])
    expect(await by('CREATED_AT', 'DESC')).toEqual(['one', 'three', 'two'])
    expect(await by('UPDATED_AT', 'ASC')).toEqual(['three', 'two', 'one'])
    expect(await by('UPDATED_AT', 'DESC')).toEqual(['one', 'two', 'three'])
  })

  it('shows every field of a client in a list as the client itself shows it, the archive date as ISO text', async () => {
    const id = await create('Shown', { tradingName: 'Shown', city: 'Roma', email: 'shown@example.test' })

    await gql(service, authorization, ARCHIVE, { id })

    const alone = (await gql(service, authorization, `query ($id: ID!) { client(id: $id) { ${FIELDS} } }`, { id })).data?.[
      'client'
    ]
    const listed = await gql(
      service,
      authorization,
      `query ($search: String) { clients(search: $search, includeArchived: true) { total items { ${FIELDS} } } }`,
      { search: `${PREFIX}Shown` }
    )

    expect(listed.data).toEqual({ clients: { total: 1, items: [alone] } })
    expect((alone as { archivedAt: string }).archivedAt).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/u)
  })

  it('pages, breaks ties by id so that no page repeats or skips a row, and an offset past the end is empty', async () => {
    const same = new Date('2026-03-01T10:00:00Z')

    await seed([
      { name: 'a', createdAt: same },
      { name: 'b', createdAt: same },
      { name: 'c', createdAt: same },
      { name: 'd', createdAt: same },
      { name: 'e', createdAt: same }
    ])

    const sort = { field: 'CREATED_AT', direction: 'DESC' }
    const all = (await names({ sort })).names
    const paged = [
      ...(await names({ sort, limit: 2, offset: 0 })).names,
      ...(await names({ sort, limit: 2, offset: 2 })).names,
      ...(await names({ sort, limit: 2, offset: 4 })).names
    ]

    expect(all).toEqual(['e', 'd', 'c', 'b', 'a'])
    expect(paged).toEqual(all)
    expect((await names({ sort: { field: 'CREATED_AT', direction: 'ASC' } })).names).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(await names({ limit: 2, offset: 10 })).toEqual({ names: [], total: 5 })
    expect(await names({ limit: null, offset: null })).toMatchObject({ total: 5 })
  })

  it.each([
    ['a limit of 0', { limit: 0 }],
    ['a limit over 100', { limit: 101 }],
    ['a negative offset', { offset: -1 }]
  ])('refuses %s with BAD_USER_INPUT', async (_label, variables) => {
    expect(codesOf(await gql(service, authorization, LIST, { search: PREFIX, ...variables }))).toEqual(['BAD_USER_INPUT'])
  })

  it.each(['tradingName', 'city', 'email', 'vatNumber', 'taxCode', 'pec', 'contactName', 'contactEmail'])(
    'finds a client by its %s',
    async (field) => {
      const value =
        field.toLowerCase().includes('email') || field === 'pec'
          ? `${PREFIX}Needle-${field}@example.test`
          : `${PREFIX}Needle-${field}`

      await create(`row-${field}`, { [field]: value })
      await create(`decoy-${field}`)

      expect(await names({ search: `${PREFIX}needle-${field}` })).toEqual({ names: [`row-${field}`], total: 1 })
    }
  )

  it('finds a client by its legal name, and by a part of it', async () => {
    await seed([{ name: 'Needle-legal' }, { name: 'decoy' }])

    expect(await names({ search: `${PREFIX}NEEDLE-LEGAL` })).toEqual({ names: ['Needle-legal'], total: 1 })
  })

  it.each(['phone', 'addressLine', 'billingEmail', 'billingCity', 'iban', 'contactPhone'])(
    'does not search %s',
    async (field) => {
      const value =
        field === 'billingEmail'
          ? `${PREFIX}needle-${field}@example.test`
          : field === 'iban'
            ? 'IT60X0542811101000000123456'
            : `${PREFIX}needle-${field}`

      await create(`row-${field}`, { [field]: value })

      expect(await names({ search: field === 'iban' ? 'it60x0542811101' : `${PREFIX}needle-${field}` })).toEqual({
        names: [],
        total: 0
      })
    }
  )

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
})

describe('client notes', () => {
  it('adds a note, lists the notes newest first on the client, updates one and deletes one', async () => {
    const id = await create('Notes')
    const add = async (body: string) =>
      (await gql(service, authorization, ADD_NOTE, { idClient: id, body })).data?.['addClientNote'] as {
        id: string
        idClient: string
        body: string
        createdAt: string
        updatedAt: string
      }

    const first = await add('  first  ')
    const second = await add('second\nline two')

    expect(first).toMatchObject({ idClient: id, body: 'first' })
    expect(second.body).toBe('second\nline two')

    const notes = ((await gql(service, authorization, GET, { id })).data?.['client'] as { notes: { id: string }[] }).notes

    expect(notes.map((note) => note.id)).toEqual([second.id, first.id])

    const updated = (await gql(service, authorization, UPDATE_NOTE, { id: first.id, body: ' first, edited ' })).data?.[
      'updateClientNote'
    ] as typeof first

    expect(updated).toMatchObject({ id: first.id, idClient: id, body: 'first, edited', createdAt: first.createdAt })
    expect(new Date(updated.updatedAt).getTime()).toBeGreaterThan(new Date(first.updatedAt).getTime())
    expect(await gql(service, authorization, DELETE_NOTE, { id: first.id })).toEqual({ data: { deleteClientNote: true } })
    expect(
      ((await gql(service, authorization, GET, { id })).data?.['client'] as { notes: { id: string }[] }).notes.map(
        (note) => note.id
      )
    ).toEqual([second.id])
  })

  it('lists notes with the same creation time by id, newest first', async () => {
    const id = await create('Ties')
    const same = new Date('2026-03-01T10:00:00Z')
    const notes = await db
      .insertInto('clientNote')
      .values(['first', 'second', 'third'].map((body) => ({ idClient: id, body, createdAt: same })))
      .returning(['id', 'body'])
      .execute()
    const listed = ((await gql(service, authorization, GET, { id })).data?.['client'] as { notes: { body: string }[] }).notes

    expect(notes.map((note) => note.body)).toEqual(['first', 'second', 'third'])
    expect(listed.map((note) => note.body)).toEqual(['third', 'second', 'first'])
  })

  it('answers NOT_FOUND for a note or a client that does not exist, and adds nothing to a missing client', async () => {
    for (const id of [MISSING, 'not-an-id']) {
      expect(codesOf(await gql(service, authorization, ADD_NOTE, { idClient: id, body: 'orphan' }))).toEqual(['NOT_FOUND'])
      expect(codesOf(await gql(service, authorization, UPDATE_NOTE, { id, body: 'x' }))).toEqual(['NOT_FOUND'])
      expect(codesOf(await gql(service, authorization, DELETE_NOTE, { id }))).toEqual(['NOT_FOUND'])
    }

    expect(await db.selectFrom('clientNote').select('id').where('body', '=', 'orphan').execute()).toEqual([])
  })

  it('refuses an empty note and one over 10000 characters with BAD_USER_INPUT, and accepts exactly 10000', async () => {
    const id = await create('Limits')
    const note = (await gql(service, authorization, ADD_NOTE, { idClient: id, body: 'kept' })).data?.['addClientNote'] as {
      id: string
    }

    expect(codesOf(await gql(service, authorization, ADD_NOTE, { idClient: id, body: '  \n ' }))).toEqual(['BAD_USER_INPUT'])
    expect(codesOf(await gql(service, authorization, ADD_NOTE, { idClient: id, body: 'x'.repeat(10001) }))).toEqual([
      'BAD_USER_INPUT'
    ])
    expect(codesOf(await gql(service, authorization, UPDATE_NOTE, { id: note.id, body: '' }))).toEqual(['BAD_USER_INPUT'])
    expect(codesOf(await gql(service, authorization, UPDATE_NOTE, { id: note.id, body: 'x'.repeat(10001) }))).toEqual([
      'BAD_USER_INPUT'
    ])
    expect((await gql(service, authorization, ADD_NOTE, { idClient: id, body: 'x'.repeat(10000) })).errors).toBeUndefined()
    expect((await gql(service, authorization, UPDATE_NOTE, { id: note.id, body: 'y'.repeat(10000) })).errors).toBeUndefined()
  })
})

describe('the sort of clients', () => {
  const by = async (sort: unknown, includeArchived = false) => (await names({ sort, includeArchived })).names
  const key = (field: string, direction = 'ASC') => ({ field, direction })
  const archivedAt = new Date('2026-01-01T00:00:00Z')

  /** Made in this order, so their ids ascend in it. */
  async function mixed() {
    await seed([
      { name: 'delta', archivedAt },
      { name: 'alfa', email: 'B@x.example', city: 'Roma' },
      { name: 'echo', email: 'a@x.example', city: 'asti', tradingName: 'two' },
      { name: 'bravo', archivedAt },
      { name: 'charlie', city: 'roma', tradingName: 'One' }
    ])
  }

  it('orders by the email ignoring case, a client with none last in both directions, ties by id in that direction', async () => {
    await mixed()

    expect(await by([key('EMAIL')], true)).toEqual(['echo', 'alfa', 'delta', 'bravo', 'charlie'])
    expect(await by([key('EMAIL', 'DESC')], true)).toEqual(['alfa', 'echo', 'charlie', 'bravo', 'delta'])
  })

  it('orders by the status: ascending the active before the archived, descending the other way round', async () => {
    await mixed()

    expect(await by([key('STATUS')], true)).toEqual(['alfa', 'echo', 'charlie', 'delta', 'bravo'])
    expect(await by([key('STATUS', 'DESC')], true)).toEqual(['bravo', 'delta', 'charlie', 'echo', 'alfa'])
    // with the archived ones left out every status is the same, and the ids decide
    expect(await by([key('STATUS', 'DESC')])).toEqual(['charlie', 'echo', 'alfa'])
  })

  it('applies several keys in order, each in its own direction', async () => {
    await mixed()

    expect(await by([key('STATUS'), key('LEGAL_NAME', 'DESC')], true)).toEqual(['echo', 'charlie', 'alfa', 'delta', 'bravo'])
    expect(await by([key('STATUS', 'DESC'), key('LEGAL_NAME')], true)).toEqual(['bravo', 'delta', 'alfa', 'charlie', 'echo'])
    expect(await by([key('CITY'), key('TRADING_NAME', 'DESC')])).toEqual(['echo', 'charlie', 'alfa'])
    expect(await by([key('CITY', 'DESC'), key('TRADING_NAME')])).toEqual(['charlie', 'alfa', 'echo'])
  })

  it.each([
    ['null', null],
    ['empty', []]
  ])('orders by legal name with a %s sort', async (_label, sort) => {
    await mixed()

    expect(await by(sort, true)).toEqual(['alfa', 'bravo', 'charlie', 'delta', 'echo'])
  })

  it('refuses a field named twice with BAD_USER_INPUT', async () => {
    const answer = await gql(service, authorization, LIST, { sort: [key('STATUS'), key('EMAIL'), key('STATUS', 'DESC')] })

    expect(codesOf(answer)).toEqual(['BAD_USER_INPUT'])
  })
})
