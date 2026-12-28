import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'

/** The service operations over the real Koa and Apollo stack and a fake PostgreSQL. */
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
const SUBDOMAIN_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0009'
const CREATED = new Date('2026-11-28T10:00:00.123Z')
const UPDATED = new Date('2026-11-28T11:30:00.456Z')

const SERVICE_ROW = {
  id: ID,
  id_subdomain: SUBDOMAIN_ID,
  name: 'nginx',
  port: 443,
  id_server: null,
  host: null,
  url: 'https://app.example.test',
  version: '2.4.1',
  repository_url: 'git@example.test:acme/app.git',
  price_cents: 1000,
  invoice_frequency: 'monthly',
  payment_terms_days: 30,
  notes: 'edge',
  created_at: CREATED,
  updated_at: UPDATED
}

const SERVER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0055'
const SERVER_ROW = {
  id: SERVER_ID,
  id_datacenter: ID,
  name: 'web1',
  notes: null,
  created_at: CREATED,
  updated_at: UPDATED,
  datacenter_name: 'Hetzner'
}

const FIELDS =
  'id idSubdomain name port url version repositoryUrl priceCents invoiceFrequency paymentTermsDays notes createdAt updatedAt'
const HOSTED = `idServer host server { id idDatacenter datacenterName name notes createdAt updatedAt }`
const EXPECTED = {
  id: ID,
  idSubdomain: SUBDOMAIN_ID,
  name: 'nginx',
  port: 443,
  url: 'https://app.example.test',
  version: '2.4.1',
  repositoryUrl: 'git@example.test:acme/app.git',
  priceCents: 1000,
  invoiceFrequency: 'MONTHLY',
  paymentTermsDays: 30,
  notes: 'edge',
  createdAt: '2026-11-28T10:00:00.123Z',
  updatedAt: '2026-11-28T11:30:00.456Z'
}

/** What the fake PostgreSQL answers: the first entry whose pattern the statement matches, no rows when none does. */
function answering(...entries: [RegExp, Record<string, unknown>[]][]): (sql: string) => Record<string, unknown>[] {
  return (sql) => entries.find(([pattern]) => pattern.test(sql))?.[1] ?? []
}

const PARENT = /^select "id" from "qpanel"."subdomain"/u
/** The reads that ask whether a price is written under a LAN website: by the subdomain for a new service, by the service after. */
const LAN_SUBDOMAIN =
  'select "qpanel"."subdomain"."id" from "qpanel"."subdomain" inner join "qpanel"."domain" on "qpanel"."domain"."id" = "qpanel"."subdomain"."id_domain" where "qpanel"."domain"."kind" = $1 and "qpanel"."subdomain"."id" = $2'
const LAN_SERVICE =
  'select "qpanel"."subdomain"."id" from "qpanel"."subdomain" inner join "qpanel"."domain" on "qpanel"."domain"."id" = "qpanel"."subdomain"."id_domain" inner join "qpanel"."service" on "qpanel"."service"."id_subdomain" = "qpanel"."subdomain"."id" where "qpanel"."domain"."kind" = $1 and "qpanel"."service"."id" = $2'
const LAN = /"qpanel"\."domain"\."kind" = \$1/u
const KNOWN_SERVERS = /^select "id" from "qpanel"."server"/u
const SERVERS = /^select "qpanel"."server"\.\*/u
const INSERT = /^insert into "qpanel"."service"/u
const UPDATE = /^update "qpanel"."service"/u

const CREATE = `mutation ($input: ServiceInput!) { createService(input: $input) { ${FIELDS} } }`
const UPDATE_MUTATION = `mutation ($id: ID!, $input: ServiceUpdateInput!) { updateService(id: $id, input: $input) { ${FIELDS} } }`
const REQUIRED = { idSubdomain: SUBDOMAIN_ID, name: ' nginx ' }
const BILLING = { priceCents: 1000, invoiceFrequency: 'MONTHLY', paymentTermsDays: 30 }

/** Every operation of the module, with variables that pass every check, so that a refusal can only be the session's. */
const OPERATIONS: [string, string][] = [
  ['createService', `mutation { createService(input: { idSubdomain: "${ID}", name: "x" }) { id } }`],
  ['updateService', `mutation { updateService(id: "${ID}", input: {}) { id } }`],
  ['deleteService', `mutation { deleteService(id: "${ID}") }`]
]

describe('every operation of the service module', () => {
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

describe('Mutation.createService over a fake PostgreSQL', () => {
  const created = answering([PARENT, [{ id: SUBDOMAIN_ID }]], [INSERT, [SERVICE_ROW]])

  it('checks the subdomain, inserts the service and answers it', async () => {
    const app = await start({ db: { rows: created } })
    const response = await app.post({
      query: CREATE,
      variables: { input: { ...REQUIRED, port: 443, ...BILLING, notes: ' edge ' } }
    })

    expect(response.json()).toEqual({ data: { createService: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'select "id" from "qpanel"."subdomain" where "id" = $1', parameters: [SUBDOMAIN_ID] },
      { sql: LAN_SUBDOMAIN, parameters: ['lan', SUBDOMAIN_ID] },
      {
        sql: 'insert into "qpanel"."service" ("price_cents", "invoice_frequency", "payment_terms_days", "port", "notes", "name", "id_subdomain") values ($1, $2, $3, $4, $5, $6, $7) returning *',
        parameters: [1000, 'monthly', 30, 443, 'edge', 'nginx', SUBDOMAIN_ID]
      }
    ])
  })

  it('refuses a price on a service of a LAN website, and inserts nothing', async () => {
    const app = await start({
      db: {
        rows: answering([PARENT, [{ id: SUBDOMAIN_ID }]], [LAN, [{ id: SUBDOMAIN_ID }]])
      }
    })
    const response = await app.post({ query: CREATE, variables: { input: { ...REQUIRED, ...BILLING } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toHaveLength(2)
  })

  it('inserts the name and the subdomain alone for a service with no port, no price and no notes', async () => {
    const app = await start({ db: { rows: created } })

    await app.post({ query: CREATE, variables: { input: REQUIRED } })

    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'insert into "qpanel"."service" ("name", "id_subdomain") values ($1, $2) returning *',
      parameters: ['nginx', SUBDOMAIN_ID]
    })
  })

  it('writes the three billing columns as null for an explicit null group', async () => {
    const app = await start({ db: { rows: created } })

    await app.post({
      query: CREATE,
      variables: { input: { ...REQUIRED, priceCents: null, invoiceFrequency: null, paymentTermsDays: null } }
    })

    expect(app.fakeDb.queries[1]?.parameters).toEqual([null, null, null, 'nginx', SUBDOMAIN_ID])
  })

  it('answers NOT_FOUND for a subdomain that is not there, and inserts nothing', async () => {
    const app = await start()
    const response = await app.post({ query: CREATE, variables: { input: REQUIRED } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    expect(app.fakeDb.statements).toHaveLength(1)
  })

  it('answers NOT_FOUND for a subdomain id that is not a UUID, without asking PostgreSQL', async () => {
    const app = await start()
    const response = await app.post({ query: CREATE, variables: { input: { ...REQUIRED, idSubdomain: 'nope' } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    expect(app.fakeDb.statements).toEqual([])
  })

  it('asks for nothing from PostgreSQL when a check fails first', async () => {
    const app = await start()
    const refusals: [string, Record<string, unknown>][] = [
      ['a blank name', { ...REQUIRED, name: '  ' }],
      ['a name over 100 characters', { ...REQUIRED, name: 'x'.repeat(101) }],
      ['port 0', { ...REQUIRED, port: 0 }],
      ['port 65536', { ...REQUIRED, port: 65_536 }],
      ['a price alone', { ...REQUIRED, priceCents: 5 }],
      ['a frequency alone', { ...REQUIRED, invoiceFrequency: 'MONTHLY' }],
      ['terms alone', { ...REQUIRED, paymentTermsDays: 30 }],
      ['a negative price', { ...REQUIRED, ...BILLING, priceCents: -1 }],
      ['terms of 366 days', { ...REQUIRED, ...BILLING, paymentTermsDays: 366 }],
      ['a price with a null frequency', { ...REQUIRED, priceCents: 5, invoiceFrequency: null, paymentTermsDays: 30 }]
    ]

    for (const [label, input] of refusals) {
      expect((await app.post({ query: CREATE, variables: { input } })).json(), label).toMatchObject({
        errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
      })
    }

    expect(app.fakeDb.statements).toEqual([])
    expect(app.reported).toEqual([])
  })

  it('accepts the bounds of the port', async () => {
    const app = await start({ db: { rows: created } })

    for (const port of [1, 65_535]) {
      expect(
        (await app.post({ query: CREATE, variables: { input: { ...REQUIRED, port } } })).json(),
        String(port)
      ).not.toHaveProperty('errors')
    }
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
        failure: Object.assign(new Error('duplicate key value violates "service_id_subdomain_name_unique"'), { code })
      }
    })
    const response = await app.post({ query: CREATE, variables: { input: REQUIRED } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: expected } }] })
    expect(response.text).not.toContain('service_id_subdomain_name_unique')
    expect(app.reported).toEqual([])
  })
})

describe('Mutation.updateService over a fake PostgreSQL', () => {
  const updated = answering([UPDATE, [SERVICE_ROW]])

  it('sets what the input names, touches updated_at and answers the service', async () => {
    const app = await start({ db: { rows: updated } })
    const response = await app.post({
      query: UPDATE_MUTATION,
      variables: { id: ID, input: { name: ' nginx ', port: null, ...BILLING, notes: '  ' } }
    })

    expect(response.json()).toEqual({ data: { updateService: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      { sql: LAN_SERVICE, parameters: ['lan', ID] },
      {
        sql: 'update "qpanel"."service" set "price_cents" = $1, "invoice_frequency" = $2, "payment_terms_days" = $3, "port" = $4, "notes" = $5, "name" = $6, "updated_at" = now() where "id" = $7 returning *',
        parameters: [1000, 'monthly', 30, null, null, 'nginx', ID]
      }
    ])
  })

  it('refuses a price on a service of a LAN website, and updates nothing', async () => {
    const app = await start({ db: { rows: answering([LAN, [{ id: SUBDOMAIN_ID }]]) } })
    const response = await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: BILLING } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toEqual([LAN_SERVICE])
  })

  it('touches updated_at for an input that names nothing', async () => {
    const app = await start({ db: { rows: updated } })

    await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: {} } })

    expect(app.fakeDb.queries[0]?.sql).toBe('update "qpanel"."service" set "updated_at" = now() where "id" = $1 returning *')
  })

  it('clears the billing group with a null price alone, and writes nothing of it when none of the three is named', async () => {
    const app = await start({ db: { rows: updated } })

    await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { priceCents: null } } })
    await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { port: 80 } } })

    expect(app.fakeDb.queries[0]?.sql).toContain(
      'set "price_cents" = $1, "invoice_frequency" = $2, "payment_terms_days" = $3, "updated_at"'
    )
    expect(app.fakeDb.queries[0]?.parameters).toEqual([null, null, null, ID])
    expect(app.fakeDb.queries[1]?.sql).toBe(
      'update "qpanel"."service" set "port" = $1, "updated_at" = now() where "id" = $2 returning *'
    )
  })

  it('answers NOT_FOUND for a service that is not there, and for an id that is not a UUID without asking PostgreSQL', async () => {
    const app = await start()

    expect((await app.post({ query: UPDATE_MUTATION, variables: { id: 'nope', input: {} } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toEqual([])
    expect((await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: {} } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toHaveLength(1)
  })

  it('refuses a bad value without asking PostgreSQL', async () => {
    const app = await start()

    for (const input of [
      { name: null },
      { name: ' ' },
      { port: 0 },
      { priceCents: 5 },
      { invoiceFrequency: 'ANNUAL' },
      { notes: 'x'.repeat(10_001) }
    ]) {
      expect(
        (await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input } })).json(),
        JSON.stringify(input)
      ).toMatchObject({
        errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
      })
    }

    expect(app.fakeDb.statements).toEqual([])
  })

  it('answers CONFLICT for a name taken in the subdomain', async () => {
    const app = await start({
      db: { rows: updated, failsOn: UPDATE, failure: Object.assign(new Error('duplicate key'), { code: '23505' }) }
    })

    expect((await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { name: 'taken' } } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'CONFLICT' } }]
    })
    expect(app.reported).toEqual([])
  })

  it('answers a service with no port, no price and no notes as nulls', async () => {
    const none = {
      ...SERVICE_ROW,
      port: null,
      notes: null,
      price_cents: null,
      invoice_frequency: null,
      payment_terms_days: null
    }
    const app = await start({ db: { rows: answering([UPDATE, [none]]) } })

    expect((await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: {} } })).json()).toMatchObject({
      data: { updateService: { port: null, priceCents: null, invoiceFrequency: null, paymentTermsDays: null, notes: null } }
    })
  })

  it.each([
    ['monthly', 'MONTHLY'],
    ['quarterly', 'QUARTERLY'],
    ['semiannual', 'SEMIANNUAL'],
    ['annual', 'ANNUAL'],
    ['one_off', 'ONE_OFF']
  ])('answers the stored frequency %s as %s', async (stored, shown) => {
    const app = await start({ db: { rows: answering([UPDATE, [{ ...SERVICE_ROW, invoice_frequency: stored }]]) } })

    expect((await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: {} } })).json()).toMatchObject({
      data: { updateService: { invoiceFrequency: shown } }
    })
  })
})

describe('a service on a server, over a fake PostgreSQL', () => {
  const hosted = { ...SERVICE_ROW, id_server: SERVER_ID, host: '10.0.0.1' }
  const world = answering(
    [PARENT, [{ id: SUBDOMAIN_ID }]],
    [KNOWN_SERVERS, [{ id: SERVER_ID }]],
    [SERVERS, [SERVER_ROW]],
    [INSERT, [hosted]],
    [UPDATE, [hosted]]
  )
  const answer = {
    idServer: SERVER_ID,
    host: '10.0.0.1',
    server: {
      id: SERVER_ID,
      idDatacenter: ID,
      datacenterName: 'Hetzner',
      name: 'web1',
      notes: null,
      createdAt: '2026-11-28T10:00:00.123Z',
      updatedAt: '2026-11-28T11:30:00.456Z'
    }
  }
  const create = `mutation ($input: ServiceInput!) { createService(input: $input) { ${HOSTED} } }`
  const update = `mutation ($id: ID!, $input: ServiceUpdateInput!) { updateService(id: $id, input: $input) { ${HOSTED} } }`

  it('createService checks the server, writes it and the host, and answers the server from one statement', async () => {
    const app = await start({ db: { rows: world } })
    const response = await app.post({
      query: create,
      variables: { input: { ...REQUIRED, idServer: SERVER_ID, host: ' 10.0.0.1 ' } }
    })

    expect(response.json()).toEqual({ data: { createService: answer } })
    expect(app.fakeDb.queries.slice(1)).toEqual([
      { sql: 'select "id" from "qpanel"."server" where "id" in ($1)', parameters: [SERVER_ID] },
      {
        sql: 'insert into "qpanel"."service" ("id_server", "host", "name", "id_subdomain") values ($1, $2, $3, $4) returning *',
        parameters: [SERVER_ID, '10.0.0.1', 'nginx', SUBDOMAIN_ID]
      },
      {
        sql: 'select "qpanel"."server".*, "qpanel"."datacenter"."name" as "datacenter_name" from "qpanel"."server" inner join "qpanel"."datacenter" on "qpanel"."datacenter"."id" = "qpanel"."server"."id_datacenter" where "qpanel"."server"."id" in ($1)',
        parameters: [SERVER_ID]
      }
    ])
  })

  it('updateService checks the server it moves to and answers it', async () => {
    const app = await start({ db: { rows: world } })
    const response = await app.post({ query: update, variables: { id: ID, input: { idServer: SERVER_ID, host: 'LocalHost' } } })

    expect(response.json()).toEqual({ data: { updateService: answer } })
    expect(app.fakeDb.queries[0]).toEqual({
      sql: 'select "id" from "qpanel"."server" where "id" in ($1)',
      parameters: [SERVER_ID]
    })
    expect(app.fakeDb.queries[1]?.parameters).toEqual([SERVER_ID, 'localhost', ID])
  })

  it('updateService clears the server and the host with null, asking for no server', async () => {
    const app = await start({ db: { rows: answering([UPDATE, [SERVICE_ROW]]) } })
    const response = await app.post({ query: update, variables: { id: ID, input: { idServer: null, host: null } } })

    expect(response.json()).toEqual({ data: { updateService: { idServer: null, host: null, server: null } } })
    expect(app.fakeDb.queries).toEqual([
      {
        sql: 'update "qpanel"."service" set "id_server" = $1, "host" = $2, "updated_at" = now() where "id" = $3 returning *',
        parameters: [null, null, ID]
      }
    ])
  })

  it.each([
    ['createService', create, { input: { ...REQUIRED, idServer: SERVER_ID } }],
    ['updateService', update, { id: ID, input: { idServer: SERVER_ID } }]
  ])('%s answers BAD_USER_INPUT for a server that is not there, and writes nothing', async (_name, query, variables) => {
    const app = await start({ db: { rows: answering([PARENT, [{ id: SUBDOMAIN_ID }]]) } })
    const response = await app.post({ query, variables })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements.every((sql) => sql.startsWith('select'))).toBe(true)
  })

  it('refuses a bad address, a bad server id and a host without a server before asking PostgreSQL', async () => {
    const app = await start()

    for (const input of [
      { ...REQUIRED, idServer: 'nope' },
      { ...REQUIRED, idServer: SERVER_ID, host: 'db1.example.test' },
      { ...REQUIRED, idServer: SERVER_ID, host: '10.0.0.0/8' },
      { ...REQUIRED, host: '10.0.0.1' },
      { ...REQUIRED, idServer: null, host: 'localhost' }
    ]) {
      expect((await app.post({ query: create, variables: { input } })).json(), JSON.stringify(input)).toMatchObject({
        errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
      })
    }

    expect(
      (await app.post({ query: update, variables: { id: ID, input: { idServer: null, host: '::1' } } })).json()
    ).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toEqual([])
  })

  it('answers a server that vanished between the two statements as none', async () => {
    const app = await start({ db: { rows: answering([UPDATE, [hosted]]) } })
    const response = await app.post({ query: update, variables: { id: ID, input: {} } })

    expect(response.json()).toEqual({ data: { updateService: { idServer: SERVER_ID, host: '10.0.0.1', server: null } } })
  })
})

describe('Mutation.deleteService over a fake PostgreSQL', () => {
  it('deletes by id and answers true', async () => {
    const app = await start({ db: { rows: answering([/^delete from "qpanel"."service"/u, [{ id: ID }]]) } })

    expect((await app.post({ query: `mutation { deleteService(id: "${ID}") }` })).json()).toEqual({
      data: { deleteService: true }
    })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'delete from "qpanel"."service" where "id" = $1 returning "id"', parameters: [ID] }
    ])
  })

  it('answers NOT_FOUND for a service that is not there, and for an id that is not a UUID without asking PostgreSQL', async () => {
    const app = await start()

    expect((await app.post({ query: `mutation { deleteService(id: "${ID}") }` })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toHaveLength(1)
    expect((await app.post({ query: 'mutation { deleteService(id: "nope") }' })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toHaveLength(1)
  })
})
