import { afterEach, describe, expect, it } from 'vitest'

import {
  ISO_IMAGE_NAME_MAX,
  readIsoImageCreate,
  readIsoImageName,
  readIsoImageUpdate
} from '../../src/modules/isoImage/input.mts'
import { startTestApp, type TestApp } from '../support/app.mts'

/** The ISO image operations: what they read, and over the real stack and a fake PostgreSQL the SQL each one sends. */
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
const CREATED = new Date('2026-12-23T10:00:00.123Z')
const UPDATED = new Date('2026-12-23T11:30:00.456Z')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ICON = { mime: 'image/png', base64: PNG.toString('base64') }

const ROW = { id: ID, name: 'Debian 13', image_mime: 'image/png', image_bytes: PNG, created_at: CREATED, updated_at: UPDATED }
const FIELDS = 'id name imageDataUrl createdAt updatedAt'
const EXPECTED = {
  id: ID,
  name: 'Debian 13',
  imageDataUrl: `data:image/png;base64,${ICON.base64}`,
  createdAt: '2026-12-23T10:00:00.123Z',
  updatedAt: '2026-12-23T11:30:00.456Z'
}

const listed = (sql: string) => (sql.includes('count(') ? [{ total: '3' }] : [ROW])
const CREATE = `mutation ($input: IsoImageInput!) { createIsoImage(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: IsoImageUpdateInput!) { updateIsoImage(id: $id, input: $input) { ${FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteIsoImage(id: $id) }'
const codeOf = (code: string) => ({ errors: [{ extensions: { code } }] })

describe('the input of an ISO image', () => {
  it('trims the name and holds it to 100 characters', () => {
    expect(ISO_IMAGE_NAME_MAX).toBe(100)
    expect(readIsoImageName(' Debian ')).toBe('Debian')
    expect(readIsoImageName('n'.repeat(100))).toHaveLength(100)

    for (const bad of [null, '  ', 'n'.repeat(101)])
      expect(() => readIsoImageName(bad)).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
  })

  it('keeps, removes or replaces the picture, both columns together', () => {
    expect(readIsoImageUpdate({})).toEqual({})
    expect(readIsoImageUpdate({ image: null })).toEqual({ imageMime: null, imageBytes: null })
    expect(readIsoImageUpdate({ name: 'a', image: ICON })).toEqual({ name: 'a', imageMime: 'image/png', imageBytes: PNG })
    expect(readIsoImageCreate({ name: ' a ' })).toEqual({ name: 'a' })
    expect(() => readIsoImageUpdate({ name: null })).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
    expect(() => readIsoImageUpdate({ image: { mime: 'image/svg+xml', base64: ICON.base64 } })).toThrow(
      expect.objectContaining({ code: 'BAD_USER_INPUT' })
    )
  })
})

describe('Query.isoImages and Query.isoImage over a fake PostgreSQL', () => {
  const both = (app: TestApp) => [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))

  it('lists them by name, with the total', async () => {
    const app = await start({ db: { rows: listed } })
    const response = await app.post({ query: `{ isoImages { total items { ${FIELDS} } } }` })
    const [items, count] = both(app)

    expect(response.json()).toEqual({ data: { isoImages: { total: 3, items: [EXPECTED] } } })
    expect(items).toEqual({
      sql: 'select * from "qpanel"."iso_image" order by lower("name") asc nulls last, "id" asc limit $1 offset $2',
      parameters: [25, 0]
    })
    expect(count).toEqual({ sql: 'select count(*) as "total" from "qpanel"."iso_image"', parameters: [] })
  })

  it('searches the name, escaped, and sorts by a column', async () => {
    const app = await start({ db: { rows: listed } })

    await app.post({
      query: '{ isoImages(search: " 100% ", sort: [{ field: CREATED_AT, direction: DESC }], limit: 10, offset: 5) { total } }'
    })

    expect(both(app)[0]).toEqual({
      sql: 'select * from "qpanel"."iso_image" where "name" ilike $1 order by "created_at" desc nulls last, "id" desc limit $2 offset $3',
      parameters: ['%100\\%%', 10, 5]
    })
  })

  it('sorts by the day of the last change', async () => {
    const app = await start({ db: { rows: listed } })

    await app.post({ query: '{ isoImages(sort: [{ field: UPDATED_AT }]) { total } }' })

    expect(both(app)[0]?.sql).toContain('order by "updated_at" asc nulls last')
  })

  it('reads one, and one with no picture', async () => {
    const app = await start({ db: { rows: () => [{ ...ROW, image_mime: null, image_bytes: null }] } })

    expect((await app.post({ query: `{ isoImage(id: "${ID}") { ${FIELDS} } }` })).json()).toEqual({
      data: { isoImage: { ...EXPECTED, imageDataUrl: null } }
    })
    expect(app.fakeDb.queries).toEqual([{ sql: 'select * from "qpanel"."iso_image" where "id" = $1', parameters: [ID] }])
  })

  it('answers NOT_FOUND for one that is not there', async () => {
    const app = await start()

    expect((await app.post({ query: `{ isoImage(id: "${ID}") { id } }` })).json()).toMatchObject(codeOf('NOT_FOUND'))
  })
})

describe('the ISO image mutations over a fake PostgreSQL', () => {
  it('creates one', async () => {
    const app = await start({ db: { rows: () => [ROW] } })

    const response = await app.post({ query: CREATE, variables: { input: { name: ' Debian 13 ', image: ICON } } })

    expect(response.json()).toEqual({ data: { createIsoImage: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      {
        sql: 'insert into "qpanel"."iso_image" ("image_mime", "image_bytes", "name") values ($1, $2, $3) returning *',
        parameters: ['image/png', PNG, 'Debian 13']
      }
    ])
  })

  it('updates what is named, and the time of the change', async () => {
    const app = await start({ db: { rows: () => [ROW] } })

    const response = await app.post({ query: UPDATE, variables: { id: ID, input: { name: 'Alpine' } } })

    expect(response.json()).toEqual({ data: { updateIsoImage: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      {
        sql: 'update "qpanel"."iso_image" set "name" = $1, "updated_at" = now() where "id" = $2 returning *',
        parameters: ['Alpine', ID]
      }
    ])
  })

  it('deletes one', async () => {
    const app = await start({ db: { rows: () => [{ id: ID }] } })

    expect((await app.post({ query: DELETE, variables: { id: ID } })).json()).toEqual({ data: { deleteIsoImage: true } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'delete from "qpanel"."iso_image" where "id" = $1 returning "id"', parameters: [ID] }
    ])
  })

  it.each([
    [UPDATE, { id: ID, input: {} }],
    [DELETE, { id: ID }]
  ])('answers NOT_FOUND for one that is not there', async (query, variables) => {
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
