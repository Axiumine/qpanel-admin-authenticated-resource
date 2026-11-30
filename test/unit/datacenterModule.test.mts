import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'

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
const CREATED = new Date('2026-11-28T10:00:00.123Z')
const UPDATED = new Date('2026-11-28T11:30:00.456Z')

const ROW = {
  id: ID,
  name: 'Hetzner FSN1',
  provider: 'Hetzner',
  region: 'fsn1',
  notes: 'main rack',
  created_at: CREATED,
  updated_at: UPDATED
}

const FIELDS = 'id name provider region notes createdAt updatedAt'
const EXPECTED = {
  id: ID,
  name: 'Hetzner FSN1',
  provider: 'Hetzner',
  region: 'fsn1',
  notes: 'main rack',
  createdAt: '2026-11-28T10:00:00.123Z',
  updatedAt: '2026-11-28T11:30:00.456Z'
}

/** Every operation of the module, with variables that pass every check, so that a refusal can only be the session's. */
const OPERATIONS: [string, string][] = [
  ['datacenters', '{ datacenters { total } }'],
  ['datacenter', `{ datacenter(id: "${ID}") { id } }`],
  ['createDatacenter', 'mutation { createDatacenter(input: { name: "x" }) { id } }'],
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
  it('lists a page: the search is a parameter, escaped, over the name, the provider and the region, and the answer carries the total', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '7' }] : [ROW]) } })
    const response = await app.post({
      query: `query ($search: String) { datacenters(search: $search, limit: 10, offset: 20) { total items { ${FIELDS} } } }`,
      variables: { search: '  100%_x\\ ' }
    })

    expect(response.json()).toEqual({ data: { datacenters: { total: 7, items: [EXPECTED] } } })

    const pattern = '%100\\%\\_x\\\\%'
    const [items, count] = [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))

    expect(items?.parameters).toEqual([pattern, pattern, pattern, 10, 20])
    expect(count?.parameters).toEqual([pattern, pattern, pattern])
    expect(items?.sql).toContain('"name" ilike $1 or "provider" ilike $2 or "region" ilike $3')
    expect(items?.sql).toContain('order by lower("name") asc nulls last, "id" asc')
    expect(items?.sql).toMatch(/^select \* from "qpanel"."datacenter" where /u)
  })

  it('lists everything when there is no search, with no where clause', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '0' }] : []) } })

    await app.post({ query: '{ datacenters { total items { id } } }' })

    const [items, count] = [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))

    expect(items?.sql).toBe(
      'select * from "qpanel"."datacenter" order by lower("name") asc nulls last, "id" asc limit $1 offset $2'
    )
    expect(items?.parameters).toEqual([25, 0])
    expect(count?.sql).toBe('select count(*) as "total" from "qpanel"."datacenter"')
  })

  it.each([
    ['NAME', 'order by lower("name") desc nulls last, "id" desc'],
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
        'a provider over 100 characters',
        `mutation { createDatacenter(input: { name: "x", provider: "${'x'.repeat(101)}" }) { id } }`
      ],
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
      sql: 'select * from "qpanel"."datacenter" where "id" = $1',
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
      variables: { input: { name: ' Hetzner FSN1 ', provider: ' Hetzner ', region: '  ', notes: null } }
    })

    expect(response.json()).toEqual({ data: { createDatacenter: EXPECTED } })
    expect(app.fakeDb.queries[0]).toEqual({
      sql: 'insert into "qpanel"."datacenter" ("provider", "region", "notes", "name") values ($1, $2, $3, $4) returning *',
      parameters: ['Hetzner', null, null, 'Hetzner FSN1']
    })
  })

  it('writes what the input names and always touches updated_at', async () => {
    const app = await start({ db: { rows: () => [ROW] } })
    const response = await app.post({
      query: `mutation { updateDatacenter(id: "${ID}", input: { region: " fsn1 " }) { ${FIELDS} } }`
    })

    expect(response.json()).toEqual({ data: { updateDatacenter: EXPECTED } })
    expect(app.fakeDb.queries[0]).toEqual({
      sql: 'update "qpanel"."datacenter" set "region" = $1, "updated_at" = now() where "id" = $2 returning *',
      parameters: ['fsn1', ID]
    })
  })

  it.each([
    ['23505', 'CONFLICT'],
    ['23001', 'CONFLICT'],
    ['23514', 'BAD_USER_INPUT']
  ])('answers a driver error with SQLSTATE %s as %s, and reports nothing', async (code, expected) => {
    const app = await start({
      db: { failsOn: /./u, failure: Object.assign(new Error('duplicate key value violates "datacenter_name_unique"'), { code }) }
    })
    const response = await app.post({ query: 'mutation { createDatacenter(input: { name: "OVH" }) { id } }' })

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
