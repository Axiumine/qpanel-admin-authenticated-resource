import { afterEach, describe, expect, it } from 'vitest'

import { GPU_NAME_MAX, readGpuName } from '../../src/modules/gpu/input.mts'
import { startTestApp, type TestApp } from '../support/app.mts'

/** The GPU model operations: what they read, and over the real stack and a fake PostgreSQL the SQL each one sends. */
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
const CREATED = new Date('2026-12-26T10:00:00.123Z')
const UPDATED = new Date('2026-12-26T11:30:00.456Z')

const ROW = { id: ID, name: 'RTX 4090', created_at: CREATED, updated_at: UPDATED }
const FIELDS = 'id name createdAt updatedAt'
const EXPECTED = {
  id: ID,
  name: 'RTX 4090',
  createdAt: '2026-12-26T10:00:00.123Z',
  updatedAt: '2026-12-26T11:30:00.456Z'
}

const listed = (sql: string) => (sql.includes('count(') ? [{ total: '3' }] : [ROW])
const CREATE = `mutation ($input: GpuInput!) { createGpu(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: GpuInput!) { updateGpu(id: $id, input: $input) { ${FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteGpu(id: $id) }'
const codeOf = (code: string) => ({ errors: [{ extensions: { code } }] })

describe('the input of a GPU model', () => {
  it('trims the name and holds it to 100 characters', () => {
    expect(GPU_NAME_MAX).toBe(100)
    expect(readGpuName(' RTX 4090 ')).toBe('RTX 4090')
    expect(readGpuName('n'.repeat(100))).toHaveLength(100)

    for (const bad of ['  ', 'n'.repeat(101)])
      expect(() => readGpuName(bad)).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
  })
})

describe('Query.gpus over a fake PostgreSQL', () => {
  const both = (app: TestApp) => [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))

  it('lists them by name, with the total', async () => {
    const app = await start({ db: { rows: listed } })
    const response = await app.post({ query: `{ gpus { total items { ${FIELDS} } } }` })
    const [items, count] = both(app)

    expect(response.json()).toEqual({ data: { gpus: { total: 3, items: [EXPECTED] } } })
    expect(items).toEqual({
      sql: 'select * from "qpanel"."gpu" order by lower("name") asc nulls last, "id" asc limit $1 offset $2',
      parameters: [25, 0]
    })
    expect(count).toEqual({ sql: 'select count(*) as "total" from "qpanel"."gpu"', parameters: [] })
  })

  it('searches the name, escaped, and sorts by a column', async () => {
    const app = await start({ db: { rows: listed } })

    await app.post({
      query: '{ gpus(search: " 100% ", sort: [{ field: CREATED_AT, direction: DESC }], limit: 10, offset: 5) { total } }'
    })

    expect(both(app)[0]).toEqual({
      sql: 'select * from "qpanel"."gpu" where "name" ilike $1 order by "created_at" desc nulls last, "id" desc limit $2 offset $3',
      parameters: ['%100\\%%', 10, 5]
    })
  })

  it('sorts by the day of the last change', async () => {
    const app = await start({ db: { rows: listed } })

    await app.post({ query: '{ gpus(sort: [{ field: UPDATED_AT }]) { total } }' })

    expect(both(app)[0]?.sql).toContain('order by "updated_at" asc nulls last')
  })
})

describe('the GPU model mutations over a fake PostgreSQL', () => {
  it('creates one', async () => {
    const app = await start({ db: { rows: () => [ROW] } })

    const response = await app.post({ query: CREATE, variables: { input: { name: ' RTX 4090 ' } } })

    expect(response.json()).toEqual({ data: { createGpu: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'insert into "qpanel"."gpu" ("name") values ($1) returning *', parameters: ['RTX 4090'] }
    ])
  })

  it('renames one, and stamps the time of the change', async () => {
    const app = await start({ db: { rows: () => [ROW] } })

    const response = await app.post({ query: UPDATE, variables: { id: ID, input: { name: ' A100 ' } } })

    expect(response.json()).toEqual({ data: { updateGpu: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      {
        sql: 'update "qpanel"."gpu" set "name" = $1, "updated_at" = now() where "id" = $2 returning *',
        parameters: ['A100', ID]
      }
    ])
  })

  it('deletes one', async () => {
    const app = await start({ db: { rows: () => [{ id: ID }] } })

    expect((await app.post({ query: DELETE, variables: { id: ID } })).json()).toEqual({ data: { deleteGpu: true } })
    expect(app.fakeDb.queries).toEqual([{ sql: 'delete from "qpanel"."gpu" where "id" = $1 returning "id"', parameters: [ID] }])
  })

  it.each([
    ['updateGpu', UPDATE, { id: ID, input: { name: 'A100' } }],
    ['deleteGpu', DELETE, { id: ID }]
  ])('%s answers NOT_FOUND for one that is not there', async (_what, query, variables) => {
    const app = await start()

    expect((await app.post({ query, variables })).json()).toMatchObject(codeOf('NOT_FOUND'))
  })

  it.each([
    ['23505', CREATE, { input: { name: 'taken' } }],
    ['23001', DELETE, { id: ID }]
  ])('answers CONFLICT for the database error %s', async (code, query, variables) => {
    const app = await start({ db: { fails: true, failure: Object.assign(new Error('refused'), { code }) } })

    expect((await app.post({ query, variables })).json()).toMatchObject(codeOf('CONFLICT'))
  })
})
