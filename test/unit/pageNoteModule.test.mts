import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'

/** The page-note operations over the real Koa and Apollo stack and a fake PostgreSQL. */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

async function start(config: Parameters<typeof startTestApp>[0] = {}): Promise<TestApp> {
  running = await startTestApp(config)

  return running
}

const READ = 'query ($page: String!) { pageNote(page: $page) { page body updatedAt } }'
const SAVE = 'mutation ($page: String!, $body: String!) { savePageNote(page: $page, body: $body) { page body updatedAt } }'
const ROW = { page: '/clients', body: 'call back', created_at: new Date(0), updated_at: new Date('2026-11-28T11:30:00.456Z') }
const NOTE = { page: '/clients', body: 'call back', updatedAt: '2026-11-28T11:30:00.456Z' }
const LONGEST_PAGE = `/${'p'.repeat(511)}`

describe('page notes over a fake PostgreSQL', () => {
  it.each([
    ['pageNote', 'query { pageNote(page: "/") { page } }'],
    ['savePageNote', 'mutation { savePageNote(page: "/", body: "x") { page } }']
  ])('%s needs the session, and nothing reaches PostgreSQL without it', async (_name, query) => {
    const app = await start()
    const response = await app.post({ query }, { authorization: `Bearer ${TOKEN.replace('access:', 'refresh:')}` })

    expect(response.status).toBe(498)
    expect(app.fakeDb.statements).toEqual([])
  })

  it('answers the note of the page', async () => {
    const app = await start({ db: { rows: () => [ROW] } })

    expect((await app.post({ query: READ, variables: { page: '/clients' } })).json()).toEqual({ data: { pageNote: NOTE } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'select * from "qpanel"."page_note" where "page" = $1', parameters: ['/clients'] }
    ])
  })

  it('answers null for a page with no note, at the longest path', async () => {
    const app = await start()

    expect((await app.post({ query: READ, variables: { page: LONGEST_PAGE } })).json()).toEqual({ data: { pageNote: null } })
  })

  it('writes the trimmed text in place of the note the page had', async () => {
    const app = await start({ db: { rows: () => [ROW] } })
    const response = await app.post({ query: SAVE, variables: { page: '/clients', body: '  call back \n' } })

    expect(response.json()).toEqual({ data: { savePageNote: NOTE } })
    expect(app.fakeDb.queries).toEqual([
      {
        sql: 'insert into "qpanel"."page_note" ("page", "body") values ($1, $2) on conflict ("page") do update set "body" = $3 returning *',
        parameters: ['/clients', 'call back', 'call back']
      }
    ])
  })

  it('deletes the note saved blank', async () => {
    const app = await start()
    const response = await app.post({ query: SAVE, variables: { page: '/clients', body: ' \n ' } })

    expect(response.json()).toEqual({ data: { savePageNote: null } })
    expect(app.fakeDb.queries).toEqual([{ sql: 'delete from "qpanel"."page_note" where "page" = $1', parameters: ['/clients'] }])
  })

  it('takes a body of 10000 characters', async () => {
    const app = await start({ db: { rows: () => [ROW] } })
    const body = 'n'.repeat(10_000)

    expect((await app.post({ query: SAVE, variables: { page: '/', body } })).json()).toEqual({ data: { savePageNote: NOTE } })
  })

  it.each([
    ['a path without its slash', READ, { page: 'clients' }],
    ['an empty path', READ, { page: '' }],
    ['a path over 512 characters', READ, { page: `${LONGEST_PAGE}p` }],
    ['a NUL in the path', READ, { page: '/a\u0000' }],
    ['a save under no path', SAVE, { page: 'clients', body: 'x' }],
    ['a body over 10000 characters', SAVE, { page: '/', body: 'n'.repeat(10_001) }],
    ['a NUL in the body', SAVE, { page: '/', body: 'a\u0000' }]
  ])('refuses %s before anything is stored', async (_case, query, variables) => {
    const app = await start()
    const response = await app.post({ query, variables })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toEqual([])
  })
})
