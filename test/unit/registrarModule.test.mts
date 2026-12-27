import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'

/**
 * The registrar operations over the real Koa and Apollo stack and a fake PostgreSQL: what no SQL can show (the order of the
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
/** A made-up password for the refused addresses, apart from them: written inside one, the release scan takes it for a real one. */
const IN_ADDRESS = 'made-up'
const CREATED = new Date('2026-11-28T10:00:00.123Z')
const UPDATED = new Date('2026-11-28T11:30:00.456Z')

const REGISTRAR_ROW = {
  id: ID,
  name: 'OVH',
  website_url: 'https://ovh.it',
  icon_mime: 'image/png',
  icon_bytes: Buffer.from([1, 2, 3]),
  created_at: CREATED,
  updated_at: UPDATED
}

/** Every operation of the module, with variables that pass every check, so that a refusal can only be the session's. */
const OPERATIONS: [string, string, Record<string, unknown>][] = [
  ['registrars', '{ registrars { total } }', {}],
  ['registrar', `{ registrar(id: "${ID}") { id } }`, {}],
  ['createRegistrar', 'mutation { createRegistrar(input: { name: "x" }) { id } }', {}],
  ['updateRegistrar', `mutation { updateRegistrar(id: "${ID}", input: {}) { id } }`, {}],
  ['deleteRegistrar', `mutation { deleteRegistrar(id: "${ID}") }`, {}]
]

describe('every operation of the registrar module', () => {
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
    const app = await start({ db: { rows: () => [REGISTRAR_ROW] } })
    const response = await app.post({ query })

    expect(response.status).toBe(200)
  })
})

describe('registrar operations over a fake PostgreSQL', () => {
  it('lists a page: the search is a parameter, escaped, and the answer carries the total', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '7' }] : [REGISTRAR_ROW]) } })
    const response = await app.post({
      query: `query ($search: String) { registrars(search: $search, limit: 10, offset: 20) {
        total items { id name websiteUrl iconDataUrl createdAt updatedAt } } }`,
      variables: { search: '  100%_x\\ ' }
    })

    expect(response.json()).toEqual({
      data: {
        registrars: {
          total: 7,
          items: [
            {
              id: ID,
              name: 'OVH',
              websiteUrl: 'https://ovh.it',
              iconDataUrl: 'data:image/png;base64,AQID',
              createdAt: '2026-11-28T10:00:00.123Z',
              updatedAt: '2026-11-28T11:30:00.456Z'
            }
          ]
        }
      }
    })

    const pattern = '%100\\%\\_x\\\\%'
    const [items, count] = [...app.fakeDb.queries].sort((a) => (a.sql.includes('count(') ? 1 : -1))

    expect(items?.parameters).toEqual([pattern, pattern, 10, 20])
    expect(count?.parameters).toEqual([pattern, pattern])
    expect(items?.sql).toContain('ilike')
    expect(items?.sql).toContain('order by lower("name") asc nulls last, "id" asc')
  })

  it('orders by the column its enum names, never by a name from the caller', async () => {
    const app = await start({ db: { rows: (sql) => (sql.includes('count(') ? [{ total: '0' }] : []) } })

    await app.post({ query: '{ registrars(sort: { field: UPDATED_AT, direction: DESC }) { total } }' })

    expect(app.fakeDb.statements.find((sql) => sql.includes(' order by '))).toContain(
      'order by "updated_at" desc nulls last, "id" desc'
    )

    const refused = await app.post({
      query: '{ registrars(sort: { field: "name; drop table registrar", direction: ASC }) { total } }'
    })

    expect(refused.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_REQUEST' } }] })
  })

  it('asks for nothing from PostgreSQL when a check fails first', async () => {
    const app = await start()
    const refusals: [string, string][] = [
      ['a limit of 0', '{ registrars(limit: 0) { total } }'],
      ['a limit of 101', '{ registrars(limit: 101) { total } }'],
      ['a negative offset', '{ registrars(offset: -1) { total } }'],
      ['a blank name', 'mutation { createRegistrar(input: { name: "  " }) { id } }'],
      ['a name over 100 characters', `mutation { createRegistrar(input: { name: "${'x'.repeat(101)}" }) { id } }`],
      ['a javascript address', 'mutation { createRegistrar(input: { name: "x", websiteUrl: "javascript:alert(1)" }) { id } }'],
      [
        'an address with a user name and a password',
        `mutation { createRegistrar(input: { name: "x", websiteUrl: "https://user:${IN_ADDRESS}@ovh.it" }) { id } }`
      ],
      [
        'an address with a user name',
        'mutation { createRegistrar(input: { name: "x", websiteUrl: "https://user@ovh.it" }) { id } }'
      ],
      [
        'an address with a password and no user name',
        `mutation { createRegistrar(input: { name: "x", websiteUrl: "http://:${IN_ADDRESS}@ovh.it/x" }) { id } }`
      ],
      [
        'an update to an address with a user name',
        `mutation { updateRegistrar(id: "${ID}", input: { websiteUrl: "https://user:${IN_ADDRESS}@ovh.it" }) { id } }`
      ],
      [
        'an SVG icon that is no SVG',
        'mutation { createRegistrar(input: { name: "x", icon: { mime: "image/svg+xml", base64: "PGh0bWwvPg==" } }) { id } }'
      ],
      ['a null name on an update', `mutation { updateRegistrar(id: "${ID}", input: { name: null }) { id } }`]
    ]

    for (const [label, query] of refusals) {
      const response = await app.post({ query })

      expect(response.json(), label).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    }

    for (const query of [
      `{ registrar(id: "nope") { id } }`,
      `mutation { updateRegistrar(id: "nope", input: {}) { id } }`,
      `mutation { deleteRegistrar(id: "nope") }`
    ]) {
      expect((await app.post({ query })).json()).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    }

    expect(app.fakeDb.statements).toEqual([])
    expect(app.reported).toEqual([])
  })

  it('answers NOT_FOUND when the statement finds no row, and the registrar when it does', async () => {
    const none = await start()

    expect((await none.post({ query: `{ registrar(id: "${ID}") { id } }` })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(
      (await none.post({ query: `mutation { updateRegistrar(id: "${ID}", input: { name: "x" }) { id } }` })).json()
    ).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    expect((await none.post({ query: `mutation { deleteRegistrar(id: "${ID}") }` })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    await none.stop()

    const some = await start({ db: { rows: () => [REGISTRAR_ROW] } })

    expect((await some.post({ query: `{ registrar(id: "${ID}") { id name } }` })).json()).toEqual({
      data: { registrar: { id: ID, name: 'OVH' } }
    })
    expect((await some.post({ query: `mutation { deleteRegistrar(id: "${ID}") }` })).json()).toEqual({
      data: { deleteRegistrar: true }
    })
  })

  it('writes the icon as two columns, the address as typed and always touches updated_at', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(4, 1)])
    const app = await start({ db: { rows: () => [REGISTRAR_ROW] } })

    await app.post({
      query: `mutation ($icon: IconInput) { updateRegistrar(id: "${ID}", input: { websiteUrl: " https://x.test ", icon: $icon }) { id } }`,
      variables: { icon: { mime: 'image/png', base64: png.toString('base64') } }
    })

    const update = app.fakeDb.queries[0]

    expect(update?.sql).toMatch(/^update "qpanel"."registrar" set /u)
    expect(update?.sql).toContain('"updated_at" = now()')
    expect(update?.parameters).toEqual(['https://x.test', 'image/png', png, ID])
  })

  it.each([
    ['23505', 'CONFLICT'],
    ['23001', 'CONFLICT'],
    ['23514', 'BAD_USER_INPUT']
  ])('answers a driver error with SQLSTATE %s as %s, and reports nothing', async (code, expected) => {
    const app = await start({
      db: { failsOn: /./u, failure: Object.assign(new Error('duplicate key value violates "registrar_name_unique"'), { code }) }
    })
    const response = await app.post({ query: 'mutation { createRegistrar(input: { name: "OVH" }) { id } }' })

    expect(response.json()).toEqual({
      data: null,
      errors: [{ message: expect.any(String) as string, extensions: { code: expected } }]
    })
    expect(response.text).not.toContain('registrar_name_unique')
    expect(app.reported).toEqual([])
  })

  it('masks any other database failure as a 500 and reports it', async () => {
    const app = await start({ db: { failsOn: /./u, failure: Object.assign(new Error('deadlock detected'), { code: '40P01' }) } })
    const response = await app.post({ query: '{ registrars { total } }' })

    expect(response.json()).toMatchObject({
      errors: [{ message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }]
    })
    expect(response.text).not.toContain('deadlock')
    expect(app.reported).toHaveLength(1)
  })
})
