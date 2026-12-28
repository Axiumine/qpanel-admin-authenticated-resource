import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'

/**
 * The domain operations over the real Koa and Apollo stack and a fake PostgreSQL: the SQL each one sends, the order of the checks,
 * what the service says to the client. The clock is `NOW` of `test/support/session.mts`: 2026-11-27, 12:00 UTC.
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
const REGISTRAR_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const CLIENT_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
const CREATED = new Date('2026-11-28T10:00:00.123Z')
const UPDATED = new Date('2026-11-28T11:30:00.456Z')

const DOMAIN_ROW = {
  id: ID,
  kind: 'public',
  name: 'xn--mller-kva.de',
  id_registrar: REGISTRAR_ID,
  id_client: CLIENT_ID,
  expires_on: '2026-12-27',
  price_cents: 1500,
  invoice_frequency: 'one_off',
  payment_terms_days: 30,
  auto_renew: true,
  notes: 'renew in October',
  created_at: CREATED,
  updated_at: UPDATED,
  registrar_name: 'OVH',
  client_name: 'Acme'
}

const CLIENT_ROW = { id: CLIENT_ID, legal_name: 'Acme', archived_at: null, created_at: CREATED, updated_at: UPDATED }

const FIELDS =
  'id kind name unicodeName idRegistrar registrarName idClient clientName expiresOn daysToExpiry priceCents invoiceFrequency paymentTermsDays autoRenew notes createdAt updatedAt'

const EXPECTED_DOMAIN = {
  id: ID,
  kind: 'PUBLIC',
  name: 'xn--mller-kva.de',
  unicodeName: 'müller.de',
  idRegistrar: REGISTRAR_ID,
  registrarName: 'OVH',
  idClient: CLIENT_ID,
  clientName: 'Acme',
  expiresOn: '2026-12-27',
  daysToExpiry: 30,
  priceCents: 1500,
  invoiceFrequency: 'ONE_OFF',
  paymentTermsDays: 30,
  autoRenew: true,
  notes: 'renew in October',
  createdAt: '2026-11-28T10:00:00.123Z',
  updatedAt: '2026-11-28T11:30:00.456Z'
}

/** A LAN website with no client and no notes, as it is stored and as it is answered. */
const LAN_ROW = {
  ...DOMAIN_ROW,
  kind: 'lan',
  name: 'app.example.lan',
  id_registrar: null,
  id_client: null,
  expires_on: null,
  price_cents: null,
  invoice_frequency: null,
  payment_terms_days: null,
  auto_renew: false,
  notes: null,
  registrar_name: null,
  client_name: null
}

const EXPECTED_LAN = {
  ...EXPECTED_DOMAIN,
  kind: 'LAN',
  name: 'app.example.lan',
  unicodeName: 'app.example.lan',
  idRegistrar: null,
  registrarName: null,
  idClient: null,
  clientName: null,
  expiresOn: null,
  daysToExpiry: null,
  priceCents: null,
  invoiceFrequency: null,
  paymentTermsDays: null,
  autoRenew: false,
  notes: null
}

/** What the fake PostgreSQL answers: the first entry whose pattern the statement matches, no rows when none does. */
function answering(...entries: [RegExp, Record<string, unknown>[]][]): (sql: string) => Record<string, unknown>[] {
  return (sql) => entries.find(([pattern]) => pattern.test(sql))?.[1] ?? []
}

/** `select registrar`, `insert domain`: the verb and the table of a statement, to compare the order of what was sent. */
function steps(app: TestApp): string[] {
  return app.fakeDb.statements.map((sql) => {
    const table = /(?:from|into|update) "qpanel"\."(\w+)"/u.exec(sql)?.[1]

    return `${sql.split(' ')[0]} ${table}`
  })
}

const COUNT = /count\(/u
const JOINED = /left join/u
const REGISTRAR_CHECK = /^select "id" from "qpanel"."registrar"/u
const CLIENT_CHECK = /^select "archived_at" from "qpanel"."client"/u
const HOLDER_CHECK = /^select "id_client" from "qpanel"."domain"/u
const INSERT = /^insert into "qpanel"."domain"/u
const UPDATE = /^update "qpanel"."domain"/u

const CREATE = `mutation ($input: DomainInput!) { createDomain(input: $input) { ${FIELDS} } }`
const UPDATE_MUTATION = `mutation ($id: ID!, $input: DomainUpdateInput!) { updateDomain(id: $id, input: $input) { ${FIELDS} } }`
const REQUIRED = { name: 'Müller.DE', idRegistrar: REGISTRAR_ID, idClient: CLIENT_ID, expiresOn: '2027-01-31', priceCents: 1500 }

/** Every operation of the module, with variables that pass every check, so that a refusal can only be the session's. */
const OPERATIONS: [string, string][] = [
  ['domains', '{ domains { total } }'],
  ['domain', `{ domain(id: "${ID}") { id } }`],
  ['Client.domains', `{ client(id: "${ID}") { domains { id } } }`],
  [
    'createDomain',
    `mutation { createDomain(input: { name: "x.com", idRegistrar: "${ID}", idClient: "${ID}", expiresOn: "2027-01-01", priceCents: 1 }) { id } }`
  ],
  ['updateDomain', `mutation { updateDomain(id: "${ID}", input: {}) { id } }`],
  ['createLanDomain', 'mutation { createLanDomain(input: { name: "app.example.lan" }) { id } }'],
  ['updateLanDomain', `mutation { updateLanDomain(id: "${ID}", input: {}) { id } }`],
  ['deleteDomain', `mutation { deleteDomain(id: "${ID}") }`]
]

describe('every operation of the domain module', () => {
  it.each(OPERATIONS)(
    '%s needs the session: without one it is refused before the body is read and nothing reaches PostgreSQL',
    async (_name, query) => {
      const app = await start()
      const response = await app.post({ query }, { authorization: `Bearer ${TOKEN.replace('access:', 'refresh:')}` })

      expect(response.status).toBe(498)
      expect(app.fakeDb.statements).toEqual([])
    }
  )
})

describe('Query.domains over a fake PostgreSQL', () => {
  it('answers a page of domains with the names of their registrar and client, and the days left from the injected clock', async () => {
    const app = await start({ db: { rows: answering([COUNT, [{ total: '7' }]], [JOINED, [DOMAIN_ROW]]) } })
    const response = await app.post({ query: `{ domains { total items { ${FIELDS} } } }` })

    expect(response.json()).toEqual({ data: { domains: { total: 7, items: [EXPECTED_DOMAIN] } } })
  })

  it('counts days for a domain that expires today, tomorrow and yesterday', async () => {
    const rows = [
      { ...DOMAIN_ROW, expires_on: '2026-11-27' },
      { ...DOMAIN_ROW, expires_on: '2026-11-28' },
      { ...DOMAIN_ROW, expires_on: '2026-11-26' }
    ]
    const app = await start({ db: { rows: answering([COUNT, [{ total: '3' }]], [JOINED, rows]) } })
    const response = await app.post({ query: '{ domains { items { expiresOn daysToExpiry } } }' })

    expect(response.json()).toEqual({
      data: {
        domains: {
          items: [
            { expiresOn: '2026-11-27', daysToExpiry: 0 },
            { expiresOn: '2026-11-28', daysToExpiry: 1 },
            { expiresOn: '2026-11-26', daysToExpiry: -1 }
          ]
        }
      }
    })
  })

  it('sends the public kind alone, no search and the name order when it is asked for nothing', async () => {
    const app = await start({ db: { rows: answering([COUNT, [{ total: '0' }]]) } })

    await app.post({ query: '{ domains { total } }' })

    const [items, count] = [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))

    expect(items?.sql).toContain(
      ' where "qpanel"."domain"."kind" = $1 order by lower("qpanel"."domain"."name") asc nulls last, "qpanel"."domain"."id" asc limit $2 offset $3'
    )
    expect(items?.sql).toContain(
      'select "qpanel"."domain".*, "qpanel"."registrar"."name" as "registrar_name", "qpanel"."client"."legal_name" as "client_name" from "qpanel"."domain" left join "qpanel"."registrar" on "qpanel"."registrar"."id" = "qpanel"."domain"."id_registrar" left join "qpanel"."client" on "qpanel"."client"."id" = "qpanel"."domain"."id_client" where'
    )
    expect(items?.parameters).toEqual(['public', 25, 0])
    expect(count?.sql).toContain(' where "qpanel"."domain"."kind" = $1')
    expect(count?.parameters).toEqual(['public'])
  })

  it.each([
    ['null', 'null'],
    ['an empty text', '""'],
    ['blanks', '"   "']
  ])('treats a search of %s as no search', async (_label, search) => {
    const app = await start({ db: { rows: answering([COUNT, [{ total: '0' }]]) } })

    await app.post({ query: `{ domains(search: ${search}) { total } }` })

    expect(app.fakeDb.statements.every((sql) => !sql.includes(' ilike '))).toBe(true)
  })

  it('searches the name with one escaped parameter, in the A-label form when the text has non-ASCII characters', async () => {
    const app = await start({ db: { rows: answering([COUNT, [{ total: '0' }]]) } })

    await app.post({ query: '{ domains(search: "  100%_x\\\\ ", limit: 10, offset: 20) { total } }' })
    await app.post({ query: '{ domains(search: " Müller.de ") { total } }' })

    const [plain, unicode] = app.fakeDb.queries.filter((query) => query.sql.includes(' limit '))

    expect(plain?.sql).toContain(' where "qpanel"."domain"."name" ilike $1 and "qpanel"."domain"."kind" = $2 order by ')
    expect(plain?.parameters).toEqual(['%100\\%\\_x\\\\%', 'public', 10, 20])
    expect(unicode?.parameters).toEqual(['%xn--mller-kva.de%', 'public', 25, 0])
  })

  it('narrows to a client, a registrar, and the domains that expire within n days, expired ones included', async () => {
    const app = await start({ db: { rows: answering([COUNT, [{ total: '0' }]]) } })

    await app.post({
      query: `{ domains(idClient: "${CLIENT_ID}", idRegistrar: "${REGISTRAR_ID}", expiringWithinDays: 30) { total } }`
    })

    const [items, count] = [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))
    const where =
      ' where "qpanel"."domain"."id_client" = $1 and "qpanel"."domain"."id_registrar" = $2 and "qpanel"."domain"."expires_on" <= $3 and "qpanel"."domain"."kind" = $4'

    expect(items?.sql).toContain(
      `${where} order by "qpanel"."domain"."expires_on" asc nulls last, "qpanel"."domain"."id" asc limit $5`
    )
    expect(items?.parameters).toEqual([CLIENT_ID, REGISTRAR_ID, '2026-12-27', 'public', 25, 0])
    expect(count?.sql).toContain(where)
    expect(count?.parameters).toEqual([CLIENT_ID, REGISTRAR_ID, '2026-12-27', 'public'])
  })

  it.each([
    ['0 days is today', 0, '2026-11-27'],
    ['1 day', 1, '2026-11-28'],
    ['90 days', 90, '2027-02-25'],
    ['3650 days', 3650, '2036-11-24']
  ])('computes the date for %s from the clock', async (_label, days, date) => {
    const app = await start({ db: { rows: answering([COUNT, [{ total: '0' }]]) } })

    await app.post({ query: `{ domains(expiringWithinDays: ${days}) { total } }` })

    expect(app.fakeDb.queries[0]?.parameters).toEqual([date, 'public', 25, 0])
  })

  it('treats a null for each filter as no filter', async () => {
    const app = await start({ db: { rows: answering([COUNT, [{ total: '0' }]]) } })

    await app.post({ query: '{ domains(idClient: null, idRegistrar: null, expiringWithinDays: null) { total } }' })

    expect(app.fakeDb.statements.every((sql) => / where "qpanel"\."domain"\."kind" = \$1(?: order by |$)/u.test(sql))).toBe(true)
    expect(app.fakeDb.statements.find((sql) => sql.includes(' order by '))).toContain('order by lower(')
  })

  it('keeps the sort the caller names, filter or not', async () => {
    const app = await start({ db: { rows: answering([COUNT, [{ total: '0' }]]) } })

    await app.post({ query: '{ domains(expiringWithinDays: 30, sort: { field: NAME, direction: DESC }) { total } }' })

    expect(app.fakeDb.statements.find((sql) => sql.includes(' order by '))).toContain(
      ' order by lower("qpanel"."domain"."name") desc nulls last, "qpanel"."domain"."id" desc limit '
    )
  })

  it('orders by the column its enum names, never by a name from the caller', async () => {
    const app = await start({ db: { rows: answering([COUNT, [{ total: '0' }]]) } })

    for (const field of ['NAME', 'EXPIRES_ON', 'PRICE_CENTS', 'CREATED_AT', 'UPDATED_AT']) {
      await app.post({ query: `{ domains(sort: { field: ${field} }) { total } }` })
      await app.post({ query: `{ domains(sort: { field: ${field}, direction: DESC }) { total } }` })
    }

    const ordered = app.fakeDb.statements
      .filter((sql) => sql.includes(' order by '))
      .map((sql) => /order by .*? limit/u.exec(sql)?.[0])
    const TABLE = '"qpanel"."domain"'

    expect(ordered).toEqual([
      `order by lower(${TABLE}."name") asc nulls last, ${TABLE}."id" asc limit`,
      `order by lower(${TABLE}."name") desc nulls last, ${TABLE}."id" desc limit`,
      `order by ${TABLE}."expires_on" asc nulls last, ${TABLE}."id" asc limit`,
      `order by ${TABLE}."expires_on" desc nulls last, ${TABLE}."id" desc limit`,
      `order by ${TABLE}."price_cents" asc nulls last, ${TABLE}."id" asc limit`,
      `order by ${TABLE}."price_cents" desc nulls last, ${TABLE}."id" desc limit`,
      `order by ${TABLE}."created_at" asc nulls last, ${TABLE}."id" asc limit`,
      `order by ${TABLE}."created_at" desc nulls last, ${TABLE}."id" desc limit`,
      `order by ${TABLE}."updated_at" asc nulls last, ${TABLE}."id" asc limit`,
      `order by ${TABLE}."updated_at" desc nulls last, ${TABLE}."id" desc limit`
    ])

    const refused = await app.post({
      query: '{ domains(sort: { field: "name; drop table domain", direction: ASC }) { total } }'
    })

    expect(refused.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_REQUEST' } }] })
  })

  it('accepts the bounds of every argument', async () => {
    const app = await start({ db: { rows: answering([COUNT, [{ total: '0' }]]) } })

    for (const args of ['limit: 1', 'limit: 100', 'offset: 0', 'expiringWithinDays: 0', 'expiringWithinDays: 3650']) {
      expect((await app.post({ query: `{ domains(${args}) { total } }` })).json(), args).toEqual({
        data: { domains: { total: 0 } }
      })
    }
  })

  it('asks for nothing from PostgreSQL when a check fails first', async () => {
    const app = await start()

    for (const args of [
      'limit: 0',
      'limit: 101',
      'offset: -1',
      'expiringWithinDays: -1',
      'expiringWithinDays: 3651',
      'idClient: "nope"',
      'idRegistrar: "nope"'
    ]) {
      expect((await app.post({ query: `{ domains(${args}) { total } }` })).json(), args).toMatchObject({
        errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
      })
    }

    expect(app.fakeDb.statements).toEqual([])
    expect(app.reported).toEqual([])
  })
})

describe('Query.domains of the LAN websites over a fake PostgreSQL', () => {
  it('asks for the kind it is told, and answers a website with none of the billing, the expiry and the names', async () => {
    const app = await start({ db: { rows: answering([COUNT, [{ total: '1' }]], [JOINED, [LAN_ROW]]) } })
    const response = await app.post({ query: `{ domains(kind: LAN) { total items { ${FIELDS} } } }` })

    expect(response.json()).toEqual({ data: { domains: { total: 1, items: [EXPECTED_LAN] } } })
    expect(app.fakeDb.queries.map((query) => query.parameters)).toContainEqual(['lan'])
    expect(app.fakeDb.queries.map((query) => query.parameters)).toContainEqual(['lan', 25, 0])
  })

  it('takes no null and no other word for a kind', async () => {
    const app = await start()

    for (const kind of ['null', 'PRIVATE', '"lan"']) {
      expect((await app.post({ query: `{ domains(kind: ${kind}) { total } }` })).json()).toHaveProperty('errors')
    }

    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('Query.domain and Client.domains over a fake PostgreSQL', () => {
  it('answers one domain by id, with the same names', async () => {
    const app = await start({ db: { rows: answering([JOINED, [DOMAIN_ROW]]) } })
    const response = await app.post({ query: `{ domain(id: "${ID}") { ${FIELDS} } }` })

    expect(response.json()).toEqual({ data: { domain: EXPECTED_DOMAIN } })
    expect(app.fakeDb.queries[0]?.sql).toContain(' where "qpanel"."domain"."id" = $1')
    expect(app.fakeDb.queries[0]?.parameters).toEqual([ID])
  })

  it('answers NOT_FOUND for an id that is not a UUID, without asking PostgreSQL, and for a domain that is not there', async () => {
    const app = await start()

    expect((await app.post({ query: '{ domain(id: "nope") { id } }' })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toEqual([])
    expect((await app.post({ query: `{ domain(id: "${ID}") { id } }` })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
  })

  it("lists a client's domains by name, with the days left, only when the query asks for them", async () => {
    const app = await start({ db: { rows: answering([JOINED, [DOMAIN_ROW]], [/"qpanel"."client"/u, [CLIENT_ROW]]) } })

    await app.post({ query: `{ client(id: "${CLIENT_ID}") { id } }` })

    expect(app.fakeDb.statements.some((sql) => sql.includes('"domain"'))).toBe(false)

    const response = await app.post({ query: `{ client(id: "${CLIENT_ID}") { id domains { ${FIELDS} } } }` })

    expect(response.json()).toEqual({ data: { client: { id: CLIENT_ID, domains: [EXPECTED_DOMAIN] } } })

    const domains = app.fakeDb.queries.find((query) => JOINED.test(query.sql))

    expect(domains?.sql).toContain(
      ' where "qpanel"."domain"."id_client" = $1 order by lower("qpanel"."domain"."name") asc nulls last, "qpanel"."domain"."id" asc'
    )
    expect(domains?.parameters).toEqual([CLIENT_ID])
  })
})

describe('Mutation.createDomain over a fake PostgreSQL', () => {
  const created = answering(
    [REGISTRAR_CHECK, [{ id: REGISTRAR_ID }]],
    [CLIENT_CHECK, [{ archived_at: null }]],
    [INSERT, [{ id: ID }]],
    [JOINED, [DOMAIN_ROW]]
  )

  it('checks the registrar and the client, inserts the A-label name and answers the joined row', async () => {
    const app = await start({ db: { rows: created } })
    const response = await app.post({ query: CREATE, variables: { input: REQUIRED } })

    expect(response.json()).toEqual({ data: { createDomain: EXPECTED_DOMAIN } })
    expect(steps(app)).toEqual(['select registrar', 'select client', 'insert domain', 'select domain'])
    expect(app.fakeDb.queries[0]?.parameters).toEqual([REGISTRAR_ID])
    expect(app.fakeDb.queries[1]?.parameters).toEqual([CLIENT_ID])

    const insert = app.fakeDb.queries[2]

    expect(insert?.sql).toBe(
      'insert into "qpanel"."domain" ("name", "id_registrar", "id_client", "expires_on", "price_cents") values ($1, $2, $3, $4, $5) returning "id"'
    )
    expect(insert?.parameters).toEqual(['xn--mller-kva.de', REGISTRAR_ID, CLIENT_ID, '2027-01-31', 1500])
    expect(app.fakeDb.queries[3]?.parameters).toEqual([ID])
  })

  it('writes the optional columns it is given, in the enum values the database stores', async () => {
    const app = await start({ db: { rows: created } })

    await app.post({
      query: CREATE,
      variables: { input: { ...REQUIRED, invoiceFrequency: 'ONE_OFF', paymentTermsDays: 0, autoRenew: true, notes: ' n ' } }
    })

    const insert = app.fakeDb.queries[2]

    expect(insert?.sql).toContain(
      '("name", "id_registrar", "id_client", "expires_on", "price_cents", "invoice_frequency", "payment_terms_days", "auto_renew", "notes")'
    )
    expect(insert?.parameters).toEqual([
      'xn--mller-kva.de',
      REGISTRAR_ID,
      CLIENT_ID,
      '2027-01-31',
      1500,
      'one_off',
      0,
      true,
      'n'
    ])
  })

  it('refuses a registrar that does not exist, before it looks at the client', async () => {
    const app = await start({ db: { rows: answering([CLIENT_CHECK, [{ archived_at: null }]]) } })
    const response = await app.post({ query: CREATE, variables: { input: REQUIRED } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toHaveLength(1)
  })

  it.each([
    ['a client that does not exist', answering([REGISTRAR_CHECK, [{ id: REGISTRAR_ID }]])],
    [
      'an archived client',
      answering([REGISTRAR_CHECK, [{ id: REGISTRAR_ID }]], [CLIENT_CHECK, [{ archived_at: new Date('2026-01-01T00:00:00Z') }]])
    ]
  ])('refuses %s, and inserts nothing', async (_label, rows) => {
    const app = await start({ db: { rows } })
    const response = await app.post({ query: CREATE, variables: { input: REQUIRED } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toHaveLength(2)
  })

  it('asks for nothing from PostgreSQL when a check fails first', async () => {
    const app = await start()
    const refusals: [string, Record<string, unknown>][] = [
      ['a blank name', { ...REQUIRED, name: '  ' }],
      ['a name that is not a domain', { ...REQUIRED, name: 'localhost' }],
      ['an IP address', { ...REQUIRED, name: '127.0.0.1' }],
      ['a date that is not real', { ...REQUIRED, expiresOn: '2026-02-30' }],
      ['a negative price', { ...REQUIRED, priceCents: -1 }],
      ['a registrar that is not a UUID', { ...REQUIRED, idRegistrar: 'nope' }],
      ['a client that is not a UUID', { ...REQUIRED, idClient: 'nope' }],
      ['terms of 366 days', { ...REQUIRED, paymentTermsDays: 366 }],
      ['a null frequency', { ...REQUIRED, invoiceFrequency: null }],
      ['a null auto-renew', { ...REQUIRED, autoRenew: null }],
      ['a null for terms', { ...REQUIRED, paymentTermsDays: null }]
    ]

    for (const [label, input] of refusals) {
      expect((await app.post({ query: CREATE, variables: { input } })).json(), label).toMatchObject({
        errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
      })
    }

    expect(app.fakeDb.statements).toEqual([])
    expect(app.reported).toEqual([])
  })

  it('refuses a frequency that is not in the enum', async () => {
    const app = await start()
    const response = await app.post({ query: CREATE, variables: { input: { ...REQUIRED, invoiceFrequency: 'one_off' } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toEqual([])
  })

  it.each([
    ['23505', 'CONFLICT'],
    ['23503', 'CONFLICT'],
    ['23514', 'BAD_USER_INPUT']
  ])('answers a driver error with SQLSTATE %s as %s, and reports nothing', async (code, expected) => {
    const app = await start({
      db: {
        rows: created,
        failsOn: INSERT,
        failure: Object.assign(new Error('duplicate key value violates "domain_name_unique"'), { code })
      }
    })
    const response = await app.post({ query: CREATE, variables: { input: REQUIRED } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: expected } }] })
    expect(response.text).not.toContain('domain_name_unique')
    expect(app.reported).toEqual([])
  })
})

describe('Mutation.updateDomain over a fake PostgreSQL', () => {
  const updated = answering([UPDATE, [{ id: ID }]], [JOINED, [DOMAIN_ROW]])

  it('sets what the input names, touches updated_at, and answers the joined row', async () => {
    const app = await start({ db: { rows: updated } })
    const response = await app.post({
      query: UPDATE_MUTATION,
      variables: {
        id: ID,
        input: { name: ' MÜLLER.de ', expiresOn: '2027-02-01', priceCents: 0, invoiceFrequency: 'SEMIANNUAL', notes: null }
      }
    })

    expect(response.json()).toEqual({ data: { updateDomain: EXPECTED_DOMAIN } })
    expect(app.fakeDb.queries).toHaveLength(2)
    expect(app.fakeDb.queries[0]?.sql).toBe(
      'update "qpanel"."domain" set "name" = $1, "expires_on" = $2, "price_cents" = $3, "invoice_frequency" = $4, "notes" = $5, "updated_at" = now() where "id" = $6 and "kind" = $7 returning "id"'
    )
    expect(app.fakeDb.queries[0]?.parameters).toEqual(['xn--mller-kva.de', '2027-02-01', 0, 'semiannual', null, ID, 'public'])
    expect(app.fakeDb.queries[1]?.parameters).toEqual([ID])
  })

  it('touches updated_at for an input that names nothing', async () => {
    const app = await start({ db: { rows: updated } })

    await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: {} } })

    expect(app.fakeDb.queries[0]?.sql).toBe(
      'update "qpanel"."domain" set "updated_at" = now() where "id" = $1 and "kind" = $2 returning "id"'
    )
  })

  it('checks a named registrar, and refuses one that does not exist', async () => {
    const ok = await start({
      db: { rows: answering([REGISTRAR_CHECK, [{ id: REGISTRAR_ID }]], [UPDATE, [{ id: ID }]], [JOINED, [DOMAIN_ROW]]) }
    })

    await ok.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { idRegistrar: REGISTRAR_ID } } })

    expect(steps(ok)).toEqual(['select registrar', 'update domain', 'select domain'])
    expect(ok.fakeDb.queries[0]?.parameters).toEqual([REGISTRAR_ID])
    await ok.stop()

    const missing = await start({ db: { rows: updated } })
    const response = await missing.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { idRegistrar: REGISTRAR_ID } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(missing.fakeDb.statements).toHaveLength(1)
  })

  it('does not ask whether the holder is archived when the named client is the one the domain has', async () => {
    const app = await start({
      db: { rows: answering([HOLDER_CHECK, [{ id_client: CLIENT_ID }]], [UPDATE, [{ id: ID }]], [JOINED, [DOMAIN_ROW]]) }
    })

    await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { idClient: CLIENT_ID } } })

    expect(steps(app)).toEqual(['select domain', 'update domain', 'select domain'])
    expect(app.fakeDb.queries[0]?.parameters).toEqual([ID, 'public'])
  })

  it('moves the domain to another client that is not archived', async () => {
    const other = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003'
    const app = await start({
      db: {
        rows: answering(
          [HOLDER_CHECK, [{ id_client: CLIENT_ID }]],
          [CLIENT_CHECK, [{ archived_at: null }]],
          [UPDATE, [{ id: ID }]],
          [JOINED, [DOMAIN_ROW]]
        )
      }
    })

    await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { idClient: other } } })

    expect(steps(app)).toEqual(['select domain', 'select client', 'update domain', 'select domain'])
    expect(app.fakeDb.queries[1]?.parameters).toEqual([other])
  })

  it.each([
    ['a client that does not exist', answering([HOLDER_CHECK, [{ id_client: CLIENT_ID }]])],
    [
      'an archived client',
      answering([HOLDER_CHECK, [{ id_client: CLIENT_ID }]], [CLIENT_CHECK, [{ archived_at: new Date('2026-01-01T00:00:00Z') }]])
    ]
  ])('refuses a move to %s, and updates nothing', async (_label, rows) => {
    const app = await start({ db: { rows } })
    const response = await app.post({
      query: UPDATE_MUTATION,
      variables: { id: ID, input: { idClient: '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003' } }
    })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements.some((sql) => sql.startsWith('update'))).toBe(false)
  })

  it('answers NOT_FOUND for a domain that is not there, whichever way it finds out', async () => {
    const app = await start()

    for (const input of [{}, { idClient: CLIENT_ID }]) {
      expect((await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input } })).json()).toMatchObject({
        errors: [{ extensions: { code: 'NOT_FOUND' } }]
      })
    }
  })

  it('refuses a bad id or a bad input without asking PostgreSQL', async () => {
    const app = await start()

    expect((await app.post({ query: UPDATE_MUTATION, variables: { id: 'nope', input: {} } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })

    for (const input of [
      { name: null },
      { name: 'a b' },
      { priceCents: null },
      { expiresOn: '2026-13-01' },
      { idClient: null }
    ]) {
      expect((await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input } })).json()).toMatchObject({
        errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
      })
    }

    expect(app.fakeDb.statements).toEqual([])
  })

  it('answers CONFLICT for a name that is taken', async () => {
    const app = await start({
      db: { rows: updated, failsOn: UPDATE, failure: Object.assign(new Error('duplicate key'), { code: '23505' }) }
    })
    const response = await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { name: 'taken.com' } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'CONFLICT' } }] })
    expect(app.reported).toEqual([])
  })
})

const CREATE_LAN = `mutation ($input: LanDomainInput!) { createLanDomain(input: $input) { ${FIELDS} } }`
const UPDATE_LAN = `mutation ($id: ID!, $input: LanDomainUpdateInput!) { updateLanDomain(id: $id, input: $input) { ${FIELDS} } }`

describe('Mutation.createLanDomain over a fake PostgreSQL', () => {
  const created = answering([CLIENT_CHECK, [{ archived_at: null }]], [INSERT, [{ id: ID }]], [JOINED, [LAN_ROW]])

  it('inserts a website of the lan kind from its name alone, with no invoicing and no client to check', async () => {
    const app = await start({ db: { rows: created } })
    const response = await app.post({ query: CREATE_LAN, variables: { input: { name: ' App.Example.LAN ' } } })

    expect(response.json()).toEqual({ data: { createLanDomain: EXPECTED_LAN } })
    expect(steps(app)).toEqual(['insert domain', 'select domain'])
    expect(app.fakeDb.queries[0]?.sql).toBe(
      'insert into "qpanel"."domain" ("name", "kind", "invoice_frequency", "payment_terms_days") values ($1, $2, $3, $4) returning "id"'
    )
    expect(app.fakeDb.queries[0]?.parameters).toEqual(['app.example.lan', 'lan', null, null])
    expect(app.fakeDb.queries[1]?.parameters).toEqual([ID])
  })

  it('checks a named client and writes it with the notes', async () => {
    const app = await start({ db: { rows: created } })

    await app.post({ query: CREATE_LAN, variables: { input: { name: 'app.example.lan', idClient: CLIENT_ID, notes: ' n ' } } })

    expect(steps(app)).toEqual(['select client', 'insert domain', 'select domain'])
    expect(app.fakeDb.queries[0]?.parameters).toEqual([CLIENT_ID])
    expect(app.fakeDb.queries[1]?.parameters).toEqual(['app.example.lan', CLIENT_ID, 'n', 'lan', null, null])
  })

  it('takes a null client for none', async () => {
    const app = await start({ db: { rows: created } })

    await app.post({ query: CREATE_LAN, variables: { input: { name: 'app.example.lan', idClient: null } } })

    expect(steps(app)).toEqual(['insert domain', 'select domain'])
    expect(app.fakeDb.queries[0]?.parameters).toEqual(['app.example.lan', null, 'lan', null, null])
  })

  it('refuses an archived client, and inserts nothing', async () => {
    const app = await start({ db: { rows: answering([CLIENT_CHECK, [{ archived_at: new Date('2026-01-01T00:00:00Z') }]]) } })
    const response = await app.post({
      query: CREATE_LAN,
      variables: { input: { name: 'app.example.lan', idClient: CLIENT_ID } }
    })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toHaveLength(1)
  })

  it('asks for nothing from PostgreSQL when a check fails first', async () => {
    const app = await start()

    for (const input of [
      { name: '  ' },
      { name: 'localhost' },
      { name: 'app.example.lan', idClient: 'nope' },
      { name: 'app.example.lan', priceCents: 1 }
    ]) {
      expect((await app.post({ query: CREATE_LAN, variables: { input } })).json()).toHaveProperty('errors')
    }

    expect(app.fakeDb.statements).toEqual([])
  })

  it('answers CONFLICT for a name that is taken', async () => {
    const app = await start({
      db: { rows: created, failsOn: INSERT, failure: Object.assign(new Error('duplicate key'), { code: '23505' }) }
    })
    const response = await app.post({ query: CREATE_LAN, variables: { input: { name: 'taken.example.lan' } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'CONFLICT' } }] })
  })
})

describe('Mutation.updateLanDomain over a fake PostgreSQL', () => {
  const updated = answering([UPDATE, [{ id: ID }]], [JOINED, [LAN_ROW]])

  it('sets what the input names on a row of the lan kind, a null client and null notes included', async () => {
    const app = await start({ db: { rows: updated } })
    const response = await app.post({
      query: UPDATE_LAN,
      variables: { id: ID, input: { name: 'APP.example.lan', idClient: null, notes: null } }
    })

    expect(response.json()).toEqual({ data: { updateLanDomain: EXPECTED_LAN } })
    expect(steps(app)).toEqual(['update domain', 'select domain'])
    expect(app.fakeDb.queries[0]?.sql).toBe(
      'update "qpanel"."domain" set "name" = $1, "id_client" = $2, "notes" = $3, "updated_at" = now() where "id" = $4 and "kind" = $5 returning "id"'
    )
    expect(app.fakeDb.queries[0]?.parameters).toEqual(['app.example.lan', null, null, ID, 'lan'])
  })

  it.each([
    ['the client it has', CLIENT_ID, ['select domain', 'update domain', 'select domain']],
    [
      'another client',
      '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003',
      ['select domain', 'select client', 'update domain', 'select domain']
    ]
  ])('asks whether the client is archived only when it is a move: %s', async (_label, idClient, sent) => {
    const app = await start({
      db: {
        rows: answering(
          [HOLDER_CHECK, [{ id_client: CLIENT_ID }]],
          [CLIENT_CHECK, [{ archived_at: null }]],
          [UPDATE, [{ id: ID }]],
          [JOINED, [LAN_ROW]]
        )
      }
    })

    await app.post({ query: UPDATE_LAN, variables: { id: ID, input: { idClient } } })

    expect(steps(app)).toEqual(sent)
    expect(app.fakeDb.queries[0]?.parameters).toEqual([ID, 'lan'])
  })

  it('answers NOT_FOUND for what is not a LAN website, whichever way it finds out', async () => {
    const app = await start()

    for (const [id, input] of [
      [ID, {}],
      [ID, { idClient: CLIENT_ID }],
      ['nope', {}]
    ] as const) {
      expect((await app.post({ query: UPDATE_LAN, variables: { id, input } })).json()).toMatchObject({
        errors: [{ extensions: { code: 'NOT_FOUND' } }]
      })
    }
  })

  it('refuses a bad input without asking PostgreSQL', async () => {
    const app = await start()

    for (const input of [{ name: null }, { name: 'a b' }, { idClient: 'nope' }]) {
      expect((await app.post({ query: UPDATE_LAN, variables: { id: ID, input } })).json()).toMatchObject({
        errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
      })
    }

    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('Mutation.deleteDomain over a fake PostgreSQL', () => {
  it('deletes by id and answers true', async () => {
    const app = await start({ db: { rows: answering([/^delete from "qpanel"."domain"/u, [{ id: ID }]]) } })

    expect((await app.post({ query: `mutation { deleteDomain(id: "${ID}") }` })).json()).toEqual({
      data: { deleteDomain: true }
    })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'delete from "qpanel"."domain" where "id" = $1 returning "id"', parameters: [ID] }
    ])
  })

  it('answers NOT_FOUND for a domain that is not there, and for an id that is not a UUID without asking PostgreSQL', async () => {
    const app = await start()

    expect((await app.post({ query: `mutation { deleteDomain(id: "${ID}") }` })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toHaveLength(1)
    expect((await app.post({ query: 'mutation { deleteDomain(id: "nope") }' })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toHaveLength(1)
  })
})

describe('the enums of the schema', () => {
  it('map every value of the database enums, so GraphQL names and stored values never drift', async () => {
    const app = await start({
      db: {
        rows: answering(
          [COUNT, [{ total: '5' }]],
          [
            JOINED,
            ['monthly', 'quarterly', 'semiannual', 'annual', 'one_off'].map((value) => ({
              ...DOMAIN_ROW,
              invoice_frequency: value
            }))
          ]
        )
      }
    })
    const response = await app.post({ query: '{ domains { items { invoiceFrequency } } }' })

    expect(response.json()).toEqual({
      data: {
        domains: {
          items: ['MONTHLY', 'QUARTERLY', 'SEMIANNUAL', 'ANNUAL', 'ONE_OFF'].map((invoiceFrequency) => ({ invoiceFrequency }))
        }
      }
    })
  })
})
