import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'

/**
 * The client operations over the real Koa and Apollo stack and a fake PostgreSQL: what no SQL can show (the order of the
 * checks, what the service says to the client) and what the integration tests, which need the datastores, leave to this suite.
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
const CREATED = new Date('2026-11-28T10:00:00.123Z')
const UPDATED = new Date('2026-11-28T11:30:00.456Z')

const CLIENT_ROW = { id: ID, legal_name: 'Acme', city: 'Roma', archived_at: null, created_at: CREATED, updated_at: UPDATED }
const NOTE_ROW = { id: ID, id_client: ID, body: 'a note', created_at: CREATED, updated_at: UPDATED }

/** Every operation of the module, with variables that pass every check, so that a refusal can only be the session's. */
const OPERATIONS: [string, string, Record<string, unknown>][] = [
  ['clients', '{ clients { total } }', {}],
  ['client', `{ client(id: "${ID}") { id notes { id } } }`, {}],
  ['createClient', 'mutation { createClient(input: { legalName: "x" }) { id } }', {}],
  ['updateClient', `mutation { updateClient(id: "${ID}", input: {}) { id } }`, {}],
  ['archiveClient', `mutation { archiveClient(id: "${ID}") { id } }`, {}],
  ['unarchiveClient', `mutation { unarchiveClient(id: "${ID}") { id } }`, {}],
  ['deleteClient', `mutation { deleteClient(id: "${ID}") }`, {}],
  ['addClientNote', `mutation { addClientNote(idClient: "${ID}", body: "x") { id } }`, {}],
  ['updateClientNote', `mutation { updateClientNote(id: "${ID}", body: "x") { id } }`, {}],
  ['deleteClientNote', `mutation { deleteClientNote(id: "${ID}") }`, {}]
]

describe('every operation of the client module', () => {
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
    const app = await start({ db: { rows: () => [CLIENT_ROW] } })
    const response = await app.post({ query })

    expect(response.status).toBe(200)
  })
})

describe('client operations over a fake PostgreSQL', () => {
  it('lists active clients unless asked otherwise, in the order the enum names, a missing value last', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '1' }] : [CLIENT_ROW]) } })
    const response = await app.post({
      query: '{ clients { total items { id legalName city archivedAt createdAt updatedAt } } }'
    })

    expect(response.json()).toEqual({
      data: {
        clients: {
          total: 1,
          items: [
            {
              id: ID,
              legalName: 'Acme',
              city: 'Roma',
              archivedAt: null,
              createdAt: '2026-11-28T10:00:00.123Z',
              updatedAt: '2026-11-28T11:30:00.456Z'
            }
          ]
        }
      }
    })

    const items = app.fakeDb.statements.find((sql) => sql.includes(' order by '))

    expect(items).toContain('"archived_at" is null')
    expect(items).toContain('order by lower("legal_name") asc nulls last, "id" asc')
    expect(items).not.toContain('ilike')
    expect(app.fakeDb.queries.every((query) => !query.sql.includes('ilike'))).toBe(true)
    expect(app.fakeDb.queries.find((query) => query.sql.includes(' order by '))?.parameters).toEqual([25, 0])

    await app.post({ query: '{ clients(includeArchived: true, sort: { field: CITY, direction: DESC }) { total } }' })

    const all = app.fakeDb.statements.filter((sql) => sql.includes(' order by ')).at(-1)

    expect(all).not.toContain('archived_at')
    expect(all).toContain('order by lower("city") desc nulls last, "id" desc')

    await app.post({ query: '{ clients(sort: { field: TRADING_NAME }) { total } }' })
    await app.post({ query: '{ clients(sort: { field: CREATED_AT, direction: DESC }) { total } }' })
    await app.post({ query: '{ clients(sort: { field: UPDATED_AT }) { total } }' })

    const ordered = app.fakeDb.statements
      .filter((sql) => sql.includes(' order by '))
      .map((sql) => /order by .*? limit/u.exec(sql)?.[0])

    expect(ordered.slice(-3)).toEqual([
      'order by lower("trading_name") asc nulls last, "id" asc limit',
      'order by "created_at" desc nulls last, "id" desc limit',
      'order by "updated_at" asc nulls last, "id" asc limit'
    ])
  })

  it('searches the nine columns with one escaped parameter each', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '0' }] : []) } })

    await app.post({ query: '{ clients(search: "a_b") { total } }' })

    const items = app.fakeDb.queries.find((query) => query.sql.includes(' order by '))

    expect(items?.parameters.slice(0, 9)).toEqual(Array<string>(9).fill('%a\\_b%'))
    expect(items?.sql.match(/ilike/gu)).toHaveLength(9)
  })

  it('reads the notes of a client newest first, only when the query asks for them', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('"client_note"') ? [NOTE_ROW] : [CLIENT_ROW]) } })

    await app.post({ query: `{ client(id: "${ID}") { id } }` })

    expect(app.fakeDb.statements.some((sql) => sql.includes('client_note'))).toBe(false)

    const response = await app.post({ query: `{ client(id: "${ID}") { id notes { id idClient body createdAt updatedAt } } }` })

    expect(response.json()).toEqual({
      data: {
        client: {
          id: ID,
          notes: [
            {
              id: ID,
              idClient: ID,
              body: 'a note',
              createdAt: '2026-11-28T10:00:00.123Z',
              updatedAt: '2026-11-28T11:30:00.456Z'
            }
          ]
        }
      }
    })
    expect(app.fakeDb.statements.find((sql) => sql.includes('client_note'))).toContain('order by "created_at" desc, "id" desc')
  })

  it('asks for nothing from PostgreSQL when a check fails first', async () => {
    const app = await start()
    const refusals: [string, string][] = [
      ['a limit of 0', '{ clients(limit: 0) { total } }'],
      ['a blank legal name', 'mutation { createClient(input: { legalName: " " }) { id } }'],
      ['a null legal name on an update', `mutation { updateClient(id: "${ID}", input: { legalName: null }) { id } }`],
      ['a bad email', 'mutation { createClient(input: { legalName: "x", email: "nope" }) { id } }'],
      ['a bad country', 'mutation { createClient(input: { legalName: "x", billingCountryCode: "ITA" }) { id } }'],
      ['a bad IBAN', 'mutation { createClient(input: { legalName: "x", iban: "IT00" }) { id } }'],
      ['a blank note', `mutation { addClientNote(idClient: "${ID}", body: "  ") { id } }`],
      ['a note over 10000 characters', `mutation { updateClientNote(id: "${ID}", body: "${'x'.repeat(10001)}") { id } }`]
    ]

    for (const [label, query] of refusals) {
      expect((await app.post({ query })).json(), label).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    }

    for (const query of [
      '{ client(id: "nope") { id } }',
      'mutation { updateClient(id: "nope", input: {}) { id } }',
      'mutation { archiveClient(id: "nope") { id } }',
      'mutation { unarchiveClient(id: "nope") { id } }',
      'mutation { deleteClient(id: "nope") }',
      'mutation { addClientNote(idClient: "nope", body: "x") { id } }',
      'mutation { updateClientNote(id: "nope", body: "x") { id } }',
      'mutation { deleteClientNote(id: "nope") }'
    ]) {
      expect((await app.post({ query })).json()).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    }

    expect(app.fakeDb.statements).toEqual([])
    expect(app.reported).toEqual([])
  })

  it('answers NOT_FOUND when the statement finds no row, and the row when it does', async () => {
    const none = await start()

    for (const query of [
      `{ client(id: "${ID}") { id } }`,
      `mutation { updateClient(id: "${ID}", input: { city: "x" }) { id } }`,
      `mutation { archiveClient(id: "${ID}") { id } }`,
      `mutation { unarchiveClient(id: "${ID}") { id } }`,
      `mutation { deleteClient(id: "${ID}") }`,
      `mutation { addClientNote(idClient: "${ID}", body: "x") { id } }`,
      `mutation { updateClientNote(id: "${ID}", body: "x") { id } }`,
      `mutation { deleteClientNote(id: "${ID}") }`
    ]) {
      expect((await none.post({ query })).json(), query).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    }

    await none.stop()

    const some = await start({ db: { rows: (sql) => (sql.includes('client_note') ? [NOTE_ROW] : [CLIENT_ROW]) } })

    for (const [query, expected] of [
      [
        `mutation { createClient(input: { legalName: "Acme" }) { id legalName } }`,
        { createClient: { id: ID, legalName: 'Acme' } }
      ],
      [`mutation { updateClient(id: "${ID}", input: { city: "Roma" }) { id } }`, { updateClient: { id: ID } }],
      [`mutation { archiveClient(id: "${ID}") { id } }`, { archiveClient: { id: ID } }],
      [`mutation { unarchiveClient(id: "${ID}") { id } }`, { unarchiveClient: { id: ID } }],
      [`mutation { deleteClient(id: "${ID}") }`, { deleteClient: true }],
      [
        `mutation { addClientNote(idClient: "${ID}", body: " a note ") { id body } }`,
        { addClientNote: { id: ID, body: 'a note' } }
      ],
      [
        `mutation { updateClientNote(id: "${ID}", body: "a note") { id body } }`,
        { updateClientNote: { id: ID, body: 'a note' } }
      ],
      [`mutation { deleteClientNote(id: "${ID}") }`, { deleteClientNote: true }]
    ] as const) {
      expect((await some.post({ query })).json(), query).toEqual({ data: expected })
    }
  })

  it('adds a note with one INSERT ... SELECT of the client, and sets updated_at on every update', async () => {
    const app = await start({ db: { rows: () => [NOTE_ROW] } })

    await app.post({ query: `mutation { addClientNote(idClient: "${ID}", body: " a note ") { id } }` })

    const insert = app.fakeDb.queries[0]

    expect(insert?.sql).toMatch(
      /^insert into "qpanel"."client_note" \("id_client", "body"\) select "id", \$1::text as "body" from "qpanel"."client" where "id" = \$2/u
    )
    expect(insert?.parameters).toEqual(['a note', ID])

    await app.post({ query: `mutation { updateClientNote(id: "${ID}", body: "b") { id } }` })
    await app.post({ query: `mutation { updateClient(id: "${ID}", input: { city: " Roma ", tradingName: null }) { id } }` })
    await app.post({ query: `mutation { archiveClient(id: "${ID}") { id } }` })
    await app.post({ query: `mutation { unarchiveClient(id: "${ID}") { id } }` })

    const [, note, client, archive, unarchive] = app.fakeDb.queries

    expect(note?.sql).toContain('"updated_at" = now()')
    expect(note?.parameters).toEqual(['b', ID])
    expect(client?.sql).toContain('"updated_at" = now()')
    expect(client?.parameters).toEqual([null, 'Roma', ID])
    expect(archive?.sql).toContain('"archived_at" = coalesce("archived_at", now())')
    expect(unarchive?.sql).toMatch(/set "archived_at" = \$1 where/u)
    expect(unarchive?.parameters).toEqual([null, ID])
  })

  it('answers CONFLICT for a client a domain still names, without reporting it', async () => {
    const app = await start({
      db: {
        failsOn: /./u,
        failure: Object.assign(new Error('update or delete on table "client" violates RESTRICT'), { code: '23001' })
      }
    })
    const response = await app.post({ query: `mutation { deleteClient(id: "${ID}") }` })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'CONFLICT' } }] })
    expect(response.text).not.toContain('RESTRICT')
    expect(app.reported).toEqual([])
  })
})
