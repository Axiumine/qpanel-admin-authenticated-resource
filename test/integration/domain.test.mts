import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The domain operations against the real thing: PostgreSQL as `qpanel_test_app` (citext, the unique name, the joins, the date
 * column read as text, the enum) and the Redis cluster as `qpanel_dev` (the session). Every row carries this file's run prefix:
 * the registrars' and the clients' names, and the label of every domain name. A test reads only what carries it and deletes what
 * it made. Never the `admin` row.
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

/**
 * Deletes what this file made. A domain restricts its registrar and its client, and an IDN's stored name (punycode) does not carry
 * the prefix, so the domains go by the clients and the registrars that do.
 */
async function clean() {
  const clients = await db.selectFrom('client').select('id').where('legalName', 'like', `${PREFIX}%`).execute()
  const registrars = await db.selectFrom('registrar').select('id').where('name', 'like', `${PREFIX}%`).execute()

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

  // A LAN website of no client: by its name, which carries the prefix.
  await db.deleteFrom('domain').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('client').where('legalName', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('registrar').where('name', 'like', `${PREFIX}%`).execute()
}

const FIELDS = `id name unicodeName idRegistrar registrarName idClient clientName expiresOn daysToExpiry priceCents invoiceFrequency
  paymentTermsDays autoRenew notes createdAt updatedAt`
const CREATE = `mutation ($input: DomainInput!) { createDomain(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: DomainUpdateInput!) { updateDomain(id: $id, input: $input) { ${FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteDomain(id: $id) }'
const GET = `query ($id: ID!) { domain(id: $id) { ${FIELDS} } }`
const LIST = `query ($search: String, $sort: [DomainSort!], $limit: Int, $offset: Int, $idClient: ID, $idRegistrar: ID, $expiringWithinDays: Int) {
  domains(search: $search, sort: $sort, limit: $limit, offset: $offset, idClient: $idClient, idRegistrar: $idRegistrar,
    expiringWithinDays: $expiringWithinDays) {
    total items { id name daysToExpiry expiresOn priceCents }
  }
}`
const CLIENT_DOMAINS = 'query ($id: ID!) { client(id: $id) { id domains { id name clientName daysToExpiry } } }'

const MISSING = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'

/** The UTC date `days` from today, as the service computes it. */
function dateIn(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
}

async function newRegistrar(name = 'Registrar'): Promise<string> {
  const row = await db
    .insertInto('registrar')
    .values({ name: `${PREFIX}${name}` })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

async function newClient(name = 'Client', archived = false): Promise<string> {
  const row = await db
    .insertInto('client')
    .values({ legalName: `${PREFIX}${name}`, ...(archived ? { archivedAt: new Date() } : {}) })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

/** A domain, made through the service. Answers its id. */
async function newDomain(
  idRegistrar: string,
  idClient: string,
  label: string,
  input: Record<string, unknown> = {}
): Promise<string> {
  const answer = await gql(service, authorization, CREATE, {
    input: { name: `${PREFIX}${label}.example`, idRegistrar, idClient, expiresOn: dateIn(100), priceCents: 1500, ...input }
  })

  expect(answer.errors).toBeUndefined()

  return (answer.data?.['createDomain'] as { id: string }).id
}

async function listed(variables: Record<string, unknown>): Promise<{ labels: string[]; total: unknown }> {
  const answer = await gql(service, authorization, LIST, { search: PREFIX, ...variables })
  const page = answer.data?.['domains'] as { total: number; items: { name: string }[] }

  return { labels: page.items.map((item) => item.name.slice(PREFIX.length).replace('.example', '')), total: page.total }
}

describe('createDomain and domain', () => {
  it('creates a domain with the defaults of the table, and reads it back with the names of its registrar and client', async () => {
    const registrar = await newRegistrar('OVH')
    const holder = await newClient('Acme')
    const answer = await gql(service, authorization, CREATE, {
      input: {
        name: `  ${PREFIX}Create.Example.  `,
        idRegistrar: registrar,
        idClient: holder,
        expiresOn: '2031-06-30',
        priceCents: 1500
      }
    })
    const domain = answer.data?.['createDomain'] as Record<string, unknown>

    expect(answer.errors).toBeUndefined()
    expect(domain).toMatchObject({
      name: `${PREFIX}create.example`,
      unicodeName: `${PREFIX}create.example`,
      idRegistrar: registrar,
      registrarName: `${PREFIX}OVH`,
      idClient: holder,
      clientName: `${PREFIX}Acme`,
      expiresOn: '2031-06-30',
      priceCents: 1500,
      invoiceFrequency: 'ANNUAL',
      paymentTermsDays: 30,
      autoRenew: false,
      notes: null
    })
    expect(typeof domain['daysToExpiry']).toBe('number')
    expect(domain['daysToExpiry']).toBeGreaterThan(1000)

    const read = await gql(service, authorization, GET, { id: domain['id'] })

    expect(read.data?.['domain']).toEqual(domain)

    const row = await db
      .selectFrom('domain')
      .selectAll()
      .where('id', '=', domain['id'] as string)
      .executeTakeFirstOrThrow()

    expect(row.expiresOn).toBe('2031-06-30')
    expect(row.invoiceFrequency).toBe('annual')
  })

  it('stores the A-label of an IDN and answers both forms', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()
    const answer = await gql(service, authorization, CREATE, {
      input: {
        name: `${PREFIX}MÜLLER.example`,
        idRegistrar: registrar,
        idClient: holder,
        expiresOn: '2031-06-30',
        priceCents: 0
      }
    })
    const domain = answer.data?.['createDomain'] as { name: string; unicodeName: string }

    expect(answer.errors).toBeUndefined()
    expect(domain.name).toMatch(/^xn--/u)
    expect(domain.name).toBe(domain.name.toLowerCase())
    expect(domain.unicodeName).toBe(`${PREFIX}müller.example`)

    const stored = await db.selectFrom('domain').select('name').where('name', '=', domain.name).execute()

    expect(stored).toHaveLength(1)
    await db.deleteFrom('domain').where('name', '=', domain.name).execute()
  })

  it('writes the frequency, the terms, the auto-renew and the notes it is given', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()
    const id = await newDomain(registrar, holder, 'billing', {
      invoiceFrequency: 'ONE_OFF',
      paymentTermsDays: 0,
      autoRenew: true,
      notes: '  renew in October  '
    })
    const row = await db.selectFrom('domain').selectAll().where('id', '=', id).executeTakeFirstOrThrow()

    expect(row).toMatchObject({ invoiceFrequency: 'one_off', paymentTermsDays: 0, autoRenew: true, notes: 'renew in October' })
  })

  it('answers CONFLICT for a name that is taken, in any case and in either form', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()

    await newDomain(registrar, holder, 'taken')

    for (const name of [`${PREFIX}taken.example`, `${PREFIX}TAKEN.Example.`]) {
      const answer = await gql(service, authorization, CREATE, {
        input: { name, idRegistrar: registrar, idClient: holder, expiresOn: dateIn(1), priceCents: 1 }
      })

      expect(codesOf(answer), name).toEqual(['CONFLICT'])
    }

    expect(service.reported).toEqual([])
  })

  it('refuses a registrar or a client that does not exist, and a client that is archived, as bad input', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()
    const archived = await newClient('Archived', true)
    const base = { name: `${PREFIX}refused.example`, expiresOn: dateIn(1), priceCents: 1 }

    for (const [label, input] of [
      ['a registrar that does not exist', { idRegistrar: MISSING, idClient: holder }],
      ['a client that does not exist', { idRegistrar: registrar, idClient: MISSING }],
      ['an archived client', { idRegistrar: registrar, idClient: archived }]
    ] as const) {
      expect(codesOf(await gql(service, authorization, CREATE, { input: { ...base, ...input } })), label).toEqual([
        'BAD_USER_INPUT'
      ])
    }

    expect(await db.selectFrom('domain').select('id').where('name', 'like', `${PREFIX}%`).execute()).toEqual([])
  })

  it('refuses what the database would not store, as bad input and never as a masked failure', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()
    const base = { name: `${PREFIX}bad.example`, idRegistrar: registrar, idClient: holder, expiresOn: dateIn(1), priceCents: 1 }

    for (const input of [
      { name: 'localhost' },
      { name: '127.0.0.1' },
      { expiresOn: '2026-02-30' },
      { expiresOn: '0000-01-01' },
      { priceCents: -1 },
      { paymentTermsDays: 366 },
      { paymentTermsDays: -1 }
    ]) {
      expect(
        codesOf(await gql(service, authorization, CREATE, { input: { ...base, ...input } })),
        JSON.stringify(input)
      ).toEqual(['BAD_USER_INPUT'])
    }

    expect(service.reported).toEqual([])
  })

  it('answers NOT_FOUND for a domain that is not there and for an id that is not a UUID', async () => {
    expect(codesOf(await gql(service, authorization, GET, { id: MISSING }))).toEqual(['NOT_FOUND'])
    expect(codesOf(await gql(service, authorization, GET, { id: 'nope' }))).toEqual(['NOT_FOUND'])
  })
})

describe('updateDomain and deleteDomain', () => {
  it('patches what the input names and nothing else, and moves updated_at', async () => {
    const registrar = await newRegistrar()
    const other = await newRegistrar('Other')
    const holder = await newClient()
    const id = await newDomain(registrar, holder, 'patch', { notes: 'keep?', autoRenew: true })
    const before = (await gql(service, authorization, GET, { id })).data?.['domain'] as Record<string, unknown>
    const answer = await gql(service, authorization, UPDATE, {
      id,
      input: {
        name: `${PREFIX}Patched.example`,
        idRegistrar: other,
        expiresOn: '2032-02-29',
        priceCents: 0,
        invoiceFrequency: 'MONTHLY',
        paymentTermsDays: 365,
        notes: null
      }
    })
    const after = answer.data?.['updateDomain'] as Record<string, unknown>

    expect(answer.errors).toBeUndefined()
    expect(after).toMatchObject({
      id,
      name: `${PREFIX}patched.example`,
      idRegistrar: other,
      registrarName: `${PREFIX}Other`,
      idClient: holder,
      expiresOn: '2032-02-29',
      priceCents: 0,
      invoiceFrequency: 'MONTHLY',
      paymentTermsDays: 365,
      autoRenew: true,
      notes: null,
      createdAt: before['createdAt']
    })
    expect(new Date(after['updatedAt'] as string).getTime()).toBeGreaterThan(new Date(before['updatedAt'] as string).getTime())

    const untouched = await gql(service, authorization, UPDATE, { id, input: {} })

    expect(untouched.data?.['updateDomain']).toMatchObject({ name: `${PREFIX}patched.example`, autoRenew: true })
  })

  it('moves a domain to another client, and refuses a move to an archived or a missing one', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()
    const other = await newClient('Other')
    const archived = await newClient('Archived', true)
    const id = await newDomain(registrar, holder, 'move')

    expect(codesOf(await gql(service, authorization, UPDATE, { id, input: { idClient: archived } }))).toEqual(['BAD_USER_INPUT'])
    expect(codesOf(await gql(service, authorization, UPDATE, { id, input: { idClient: MISSING } }))).toEqual(['BAD_USER_INPUT'])
    expect(codesOf(await gql(service, authorization, UPDATE, { id, input: { idRegistrar: MISSING } }))).toEqual([
      'BAD_USER_INPUT'
    ])
    expect((await gql(service, authorization, UPDATE, { id, input: { idClient: other } })).data?.['updateDomain']).toMatchObject(
      {
        idClient: other,
        clientName: `${PREFIX}Other`
      }
    )
  })

  it('keeps a domain of an archived client editable, and lets an update name the holder it already has', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()
    const id = await newDomain(registrar, holder, 'archived-holder')

    await db.updateTable('client').set({ archivedAt: new Date() }).where('id', '=', holder).execute()

    const answer = await gql(service, authorization, UPDATE, { id, input: { idClient: holder, notes: 'still editable' } })

    expect(answer.errors).toBeUndefined()
    expect(answer.data?.['updateDomain']).toMatchObject({ idClient: holder, notes: 'still editable' })
  })

  it('answers CONFLICT for a name taken by another domain, and NOT_FOUND for a domain that is not there', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()

    await newDomain(registrar, holder, 'one')

    const two = await newDomain(registrar, holder, 'two')

    expect(codesOf(await gql(service, authorization, UPDATE, { id: two, input: { name: `${PREFIX}ONE.example` } }))).toEqual([
      'CONFLICT'
    ])
    expect(codesOf(await gql(service, authorization, UPDATE, { id: MISSING, input: { notes: 'x' } }))).toEqual(['NOT_FOUND'])
    expect(codesOf(await gql(service, authorization, UPDATE, { id: MISSING, input: { idClient: holder } }))).toEqual([
      'NOT_FOUND'
    ])
  })

  it('deletes a domain once, and then answers NOT_FOUND', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()
    const id = await newDomain(registrar, holder, 'delete')

    expect((await gql(service, authorization, DELETE, { id })).data).toEqual({ deleteDomain: true })
    expect(codesOf(await gql(service, authorization, GET, { id }))).toEqual(['NOT_FOUND'])
    expect(codesOf(await gql(service, authorization, DELETE, { id }))).toEqual(['NOT_FOUND'])
  })

  it('frees the registrar and the client of the restriction once its last domain is deleted', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()
    const id = await newDomain(registrar, holder, 'restrict')
    const deleteClient = 'mutation ($id: ID!) { deleteClient(id: $id) }'
    const deleteRegistrar = 'mutation ($id: ID!) { deleteRegistrar(id: $id) }'

    expect(codesOf(await gql(service, authorization, deleteClient, { id: holder }))).toEqual(['CONFLICT'])
    expect(codesOf(await gql(service, authorization, deleteRegistrar, { id: registrar }))).toEqual(['CONFLICT'])
    await gql(service, authorization, DELETE, { id })
    expect((await gql(service, authorization, deleteClient, { id: holder })).data).toEqual({ deleteClient: true })
    expect((await gql(service, authorization, deleteRegistrar, { id: registrar })).data).toEqual({ deleteRegistrar: true })
  })
})

describe('domains', () => {
  it('searches the name, and a % or an _ in the search matches itself and nothing else', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()

    await newDomain(registrar, holder, 'alpha')
    await newDomain(registrar, holder, 'beta')

    expect(await listed({})).toEqual({ labels: ['alpha', 'beta'], total: 2 })
    expect(await listed({ search: `${PREFIX}ALPH` })).toEqual({ labels: ['alpha'], total: 1 })
    expect(await listed({ search: `${PREFIX}%` })).toEqual({ labels: [], total: 0 })
    expect(await listed({ search: `${PREFIX}_lpha` })).toEqual({ labels: [], total: 0 })
    expect(await listed({ search: '   ' })).toMatchObject({ total: expect.any(Number) as number })
  })

  it('finds an IDN by the text a person types', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()
    const id = await newDomain(registrar, holder, 'plain')
    const idn = (
      await gql(service, authorization, CREATE, {
        input: {
          name: `${PREFIX}straße.example`,
          idRegistrar: registrar,
          idClient: holder,
          expiresOn: dateIn(100),
          priceCents: 1
        }
      })
    ).data?.['createDomain'] as { id: string; name: string }

    const found = async (search: string) =>
      ((await gql(service, authorization, LIST, { search })).data?.['domains'] as { items: { id: string }[] }).items.map(
        (item) => item.id
      )

    expect(await found(`${PREFIX}straße.example`)).toEqual([idn.id])
    expect(await found(idn.name)).toEqual([idn.id])
    expect(await found(`${PREFIX}plain`)).toEqual([id])
  })

  it('narrows to a client and a registrar', async () => {
    const registrar = await newRegistrar()
    const other = await newRegistrar('Other')
    const holder = await newClient()
    const second = await newClient('Second')

    await newDomain(registrar, holder, 'a1')
    await newDomain(other, holder, 'a2')
    await newDomain(registrar, second, 'b1')

    expect(await listed({ idClient: holder })).toEqual({ labels: ['a1', 'a2'], total: 2 })
    expect(await listed({ idRegistrar: registrar })).toEqual({ labels: ['a1', 'b1'], total: 2 })
    expect(await listed({ idClient: holder, idRegistrar: registrar })).toEqual({ labels: ['a1'], total: 1 })
    expect(await listed({ idClient: MISSING })).toEqual({ labels: [], total: 0 })
    expect(codesOf(await gql(service, authorization, LIST, { idClient: 'nope' }))).toEqual(['BAD_USER_INPUT'])
  })

  it('keeps the domains that expire within n days, the expired ones included, soonest first', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()

    await newDomain(registrar, holder, 'expired', { expiresOn: '2020-01-01' })
    await newDomain(registrar, holder, 'today', { expiresOn: dateIn(0) })
    await newDomain(registrar, holder, 'soon', { expiresOn: dateIn(5) })
    await newDomain(registrar, holder, 'later', { expiresOn: dateIn(40) })
    await newDomain(registrar, holder, 'far', { expiresOn: dateIn(400) })

    expect(await listed({ expiringWithinDays: 0 })).toEqual({ labels: ['expired', 'today'], total: 2 })
    expect(await listed({ expiringWithinDays: 5 })).toEqual({ labels: ['expired', 'today', 'soon'], total: 3 })
    expect(await listed({ expiringWithinDays: 30 })).toEqual({ labels: ['expired', 'today', 'soon'], total: 3 })
    expect(await listed({ expiringWithinDays: 90 })).toEqual({ labels: ['expired', 'today', 'soon', 'later'], total: 4 })
    expect(await listed({ expiringWithinDays: 3650 })).toEqual({
      labels: ['expired', 'today', 'soon', 'later', 'far'],
      total: 5
    })
    expect(await listed({})).toEqual({ labels: ['expired', 'far', 'later', 'soon', 'today'], total: 5 })
    expect(await listed({ expiringWithinDays: 90, sort: { field: 'NAME', direction: 'DESC' } })).toEqual({
      labels: ['today', 'soon', 'later', 'expired'],
      total: 4
    })
  })

  it('counts the days left from today, negative once the domain has expired', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()

    await newDomain(registrar, holder, 'gone', { expiresOn: dateIn(-3) })
    await newDomain(registrar, holder, 'ahead', { expiresOn: dateIn(10) })

    const page = (await gql(service, authorization, LIST, { search: PREFIX, sort: { field: 'EXPIRES_ON' } })).data?.[
      'domains'
    ] as {
      items: { daysToExpiry: number }[]
    }
    const days = page.items.map((item) => item.daysToExpiry)

    // The test and the service may sit on either side of midnight UTC
    expect(days[0]).toBeGreaterThanOrEqual(-4)
    expect(days[0]).toBeLessThanOrEqual(-3)
    expect(days[1]).toBeGreaterThanOrEqual(9)
    expect(days[1]).toBeLessThanOrEqual(10)
  })

  it('sorts by each field in both directions, breaks ties by id, and pages without repeating or dropping a row', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient()

    await newDomain(registrar, holder, 'b', { priceCents: 300, expiresOn: '2031-01-02' })
    await newDomain(registrar, holder, 'a', { priceCents: 300, expiresOn: '2031-01-03' })
    await newDomain(registrar, holder, 'c', { priceCents: 100, expiresOn: '2031-01-01' })
    await newDomain(registrar, holder, 'd', { priceCents: 200, expiresOn: '2031-01-01' })

    // The two rows with the same price and the same expiry take the order of their ids, which is the order they were made in
    expect((await listed({ sort: { field: 'NAME' } })).labels).toEqual(['a', 'b', 'c', 'd'])
    expect((await listed({ sort: { field: 'NAME', direction: 'DESC' } })).labels).toEqual(['d', 'c', 'b', 'a'])
    expect((await listed({ sort: { field: 'EXPIRES_ON' } })).labels).toEqual(['c', 'd', 'b', 'a'])
    expect((await listed({ sort: { field: 'EXPIRES_ON', direction: 'DESC' } })).labels).toEqual(['a', 'b', 'd', 'c'])
    expect((await listed({ sort: { field: 'PRICE_CENTS' } })).labels).toEqual(['c', 'd', 'b', 'a'])
    expect((await listed({ sort: { field: 'PRICE_CENTS', direction: 'DESC' } })).labels).toEqual(['a', 'b', 'd', 'c'])
    expect((await listed({ sort: { field: 'CREATED_AT' } })).labels).toEqual(['b', 'a', 'c', 'd'])
    expect((await listed({ sort: { field: 'CREATED_AT', direction: 'DESC' } })).labels).toEqual(['d', 'c', 'a', 'b'])

    // The table's trigger sets updated_at on every UPDATE, so touching `c` makes it the most recently updated
    await db.updateTable('domain').set({ notes: 'touched' }).where('name', '=', `${PREFIX}c.example`).execute()
    expect((await listed({ sort: { field: 'UPDATED_AT' } })).labels).toEqual(['b', 'a', 'd', 'c'])
    expect((await listed({ sort: { field: 'UPDATED_AT', direction: 'DESC' } })).labels).toEqual(['c', 'd', 'a', 'b'])

    const first = await listed({ sort: { field: 'NAME' }, limit: 3, offset: 0 })
    const second = await listed({ sort: { field: 'NAME' }, limit: 3, offset: 3 })

    expect(first).toEqual({ labels: ['a', 'b', 'c'], total: 4 })
    expect(second).toEqual({ labels: ['d'], total: 4 })
  })

  it('lists the domains of a client on the client, by name, with the days left', async () => {
    const registrar = await newRegistrar()
    const holder = await newClient('Holder')
    const empty = await newClient('Empty')

    await newDomain(registrar, holder, 'zulu')
    await newDomain(registrar, holder, 'alfa')

    const answer = await gql(service, authorization, CLIENT_DOMAINS, { id: holder })
    const client = answer.data?.['client'] as { domains: { name: string; clientName: string; daysToExpiry: number }[] }

    expect(client.domains.map((domain) => domain.name)).toEqual([`${PREFIX}alfa.example`, `${PREFIX}zulu.example`])
    expect(client.domains.every((domain) => domain.clientName === `${PREFIX}Holder`)).toBe(true)
    expect(client.domains[0]?.daysToExpiry).toBeGreaterThan(90)

    const none = await gql(service, authorization, CLIENT_DOMAINS, { id: empty })

    expect(none.data?.['client']).toEqual({ id: empty, domains: [] })
  })
})

describe('the sort of domains', () => {
  const by = async (sort: unknown, variables: Record<string, unknown> = {}) => (await listed({ ...variables, sort })).labels
  const key = (field: string, direction = 'ASC') => ({ field, direction })

  /** A client whose trading name would order it the other way round: the list orders by the legal name, which the row shows. */
  async function newHolder(legalName: string, tradingName: string): Promise<string> {
    const row = await db
      .insertInto('client')
      .values({ legalName: `${PREFIX}${legalName}`, tradingName })
      .returning('id')
      .executeTakeFirstOrThrow()

    return row.id
  }

  /** Made in this order, so their ids ascend in it. */
  async function held() {
    const zulu = await newRegistrar('zulu')
    const alfa = await newRegistrar('Alfa')
    const bravo = await newHolder('Bravo', 'a')
    const adam = await newHolder('adam', 'z')

    await newDomain(zulu, adam, 'n1', { priceCents: 100, expiresOn: '2031-03-01' })
    await newDomain(alfa, bravo, 'n2', { priceCents: 200, expiresOn: '2031-02-01' })
    await newDomain(zulu, bravo, 'n3', { priceCents: 300, expiresOn: '2031-01-01' })
    await newDomain(alfa, adam, 'n4', { priceCents: 200, expiresOn: '2031-04-01' })
  }

  it("orders by the registrar's name ignoring case, either direction, ties by id in that direction", async () => {
    await held()

    expect(await by([key('REGISTRAR_NAME')])).toEqual(['n2', 'n4', 'n1', 'n3'])
    expect(await by([key('REGISTRAR_NAME', 'DESC')])).toEqual(['n3', 'n1', 'n4', 'n2'])
  })

  it("orders by the client's legal name ignoring case, either direction", async () => {
    await held()

    expect(await by([key('CLIENT_NAME')])).toEqual(['n1', 'n4', 'n2', 'n3'])
    expect(await by([key('CLIENT_NAME', 'DESC')])).toEqual(['n3', 'n2', 'n4', 'n1'])
  })

  it('applies several keys in order, each in its own direction, and pages through them', async () => {
    await held()

    expect(await by([key('REGISTRAR_NAME'), key('CLIENT_NAME', 'DESC')])).toEqual(['n2', 'n4', 'n3', 'n1'])
    expect(await by([key('CLIENT_NAME', 'DESC'), key('PRICE_CENTS')])).toEqual(['n2', 'n3', 'n1', 'n4'])
    expect(await by([key('PRICE_CENTS', 'DESC'), key('EXPIRES_ON')])).toEqual(['n3', 'n2', 'n4', 'n1'])
    expect(await by([key('PRICE_CENTS'), key('EXPIRES_ON', 'DESC')])).toEqual(['n1', 'n4', 'n2', 'n3'])

    const sort = [key('CLIENT_NAME'), key('REGISTRAR_NAME'), key('NAME', 'DESC')]

    expect(await by(sort, { limit: 3 })).toEqual(['n4', 'n1', 'n2'])
    expect(await by(sort, { limit: 3, offset: 3 })).toEqual(['n3'])
  })

  it.each([
    ['null', null],
    ['empty', []]
  ])('keeps its two default orders with a %s sort: by name, and soonest first under the expiry filter', async (_label, sort) => {
    await held()

    expect(await by(sort)).toEqual(['n1', 'n2', 'n3', 'n4'])
    expect(await by(sort, { expiringWithinDays: 3650 })).toEqual(['n3', 'n2', 'n1', 'n4'])
  })

  it('refuses a field named twice with BAD_USER_INPUT', async () => {
    const answer = await gql(service, authorization, LIST, { sort: [key('NAME'), key('NAME', 'DESC')] })

    expect(codesOf(answer)).toEqual(['BAD_USER_INPUT'])
  })
})

describe('LAN websites', () => {
  const FIELDS_LAN =
    'id kind name idRegistrar idClient clientName expiresOn daysToExpiry priceCents invoiceFrequency paymentTermsDays'
  const CREATE_LAN = `mutation ($input: LanDomainInput!) { createLanDomain(input: $input) { ${FIELDS_LAN} } }`
  const UPDATE_LAN = `mutation ($id: ID!, $input: LanDomainUpdateInput!) { updateLanDomain(id: $id, input: $input) { ${FIELDS_LAN} } }`
  const LIST_KIND = `query ($search: String, $kind: DomainKind! = PUBLIC) {
    domains(search: $search, kind: $kind) { total items { kind name clientName } }
  }`
  const name = `${PREFIX}intranet.example.lan`

  it('is made with a name alone, listed apart from the public domains, moved to a client and left again', async () => {
    const idRegistrar = await newRegistrar()
    const idClient = await newClient()
    await newDomain(idRegistrar, idClient, 'public')

    const made = await gql(service, authorization, CREATE_LAN, { input: { name: name.toUpperCase() } })
    const website = made.data?.['createLanDomain'] as { id: string }

    expect(website).toMatchObject({
      kind: 'LAN',
      name,
      idRegistrar: null,
      idClient: null,
      clientName: null,
      expiresOn: null,
      daysToExpiry: null,
      priceCents: null,
      invoiceFrequency: null,
      paymentTermsDays: null
    })

    const lan = await gql(service, authorization, LIST_KIND, { search: PREFIX, kind: 'LAN' })
    const publicOnes = await gql(service, authorization, LIST_KIND, { search: PREFIX })

    expect(lan.data?.['domains']).toEqual({ total: 1, items: [{ kind: 'LAN', name, clientName: null }] })
    expect(publicOnes.data?.['domains']).toMatchObject({ total: 1, items: [{ kind: 'PUBLIC' }] })

    const held = await gql(service, authorization, UPDATE_LAN, { id: website.id, input: { idClient } })

    expect(held.data?.['updateLanDomain']).toMatchObject({ idClient, clientName: `${PREFIX}Client` })

    const freed = await gql(service, authorization, UPDATE_LAN, { id: website.id, input: { idClient: null } })

    expect(freed.data?.['updateLanDomain']).toMatchObject({ idClient: null, clientName: null })
  })

  it('is not changed as a public domain, nor a public domain as a website', async () => {
    const domainId = await newDomain(await newRegistrar(), await newClient(), 'public')
    const made = await gql(service, authorization, CREATE_LAN, { input: { name } })
    const { id } = made.data?.['createLanDomain'] as { id: string }

    expect(codesOf(await gql(service, authorization, UPDATE, { id, input: { priceCents: 1 } }))).toEqual(['NOT_FOUND'])
    expect(codesOf(await gql(service, authorization, UPDATE_LAN, { id: domainId, input: {} }))).toEqual(['NOT_FOUND'])
  })
})
