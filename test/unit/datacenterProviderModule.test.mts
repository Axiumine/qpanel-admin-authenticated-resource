import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'
import { errorCodes, expectNoPlaintext, FAKE, RING, sent } from '../support/vault.mts'

/**
 * The datacenter provider operations over the real Koa and Apollo stack, a fake PostgreSQL and a throwaway master key ring: the
 * SQL each one sends, what is written for each password case, and that no plaintext reaches a response or an error.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

const ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const SECRET = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003'
const NEW_SECRET = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0004'

const providerRow = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: ID,
  name: 'Hetzner',
  website_url: 'https://hetzner.example',
  username: 'ada',
  id_secret: SECRET,
  logo_mime: null,
  logo_bytes: null,
  color: '#ff0000',
  created_at: new Date('2026-11-28T10:00:00.123Z'),
  updated_at: new Date('2026-11-28T11:30:00.456Z'),
  ...extra
})

const ANSWER = {
  id: ID,
  name: 'Hetzner',
  websiteUrl: 'https://hetzner.example',
  username: 'ada',
  hasPassword: true,
  secretId: SECRET,
  logoDataUrl: null,
  color: '#ff0000',
  createdAt: '2026-11-28T10:00:00.123Z',
  updatedAt: '2026-11-28T11:30:00.456Z'
}

interface Scene {
  /** What the row of the provider says about its secret (`null`: none). */
  readonly idSecret?: string | null
  readonly found?: boolean
  readonly failsOn?: RegExp
  readonly failure?: unknown
}

async function start(scene: Scene = {}): Promise<TestApp> {
  const idSecret = scene.idSecret === undefined ? SECRET : scene.idSecret
  const found = scene.found ?? true

  running = await startTestApp({
    masterKeyRing: RING,
    db: {
      ...(scene.failsOn === undefined ? {} : { failsOn: scene.failsOn }),
      ...(scene.failure === undefined ? {} : { failure: scene.failure }),
      rows: (sql) => {
        if (sql.startsWith('select uuidv7')) return [{ id: NEW_SECRET }]
        if (sql.includes('count(')) return [{ total: '7' }]
        if (sql.startsWith('update "qpanel"."secret"')) return [{ id: SECRET }]
        if (sql.includes('"qpanel"."datacenter_provider"')) return found ? [providerRow({ id_secret: idSecret })] : []

        return []
      }
    }
  })

  return running
}

const FIELDS = 'id name websiteUrl username hasPassword secretId logoDataUrl color createdAt updatedAt'
const CREATE = `mutation ($input: DatacenterProviderInput!) { createDatacenterProvider(input: $input) { ${FIELDS} } }`
const UPDATE = `mutation ($id: ID!, $input: DatacenterProviderUpdateInput!) { updateDatacenterProvider(id: $id, input: $input) { ${FIELDS} } }`
const DELETE = 'mutation ($id: ID!) { deleteDatacenterProvider(id: $id) }'
const PROVIDERS = '"qpanel"."datacenter_provider"'

const create = (app: TestApp, input: Record<string, unknown>) =>
  app.post({ query: CREATE, variables: { input: { name: 'Hetzner', ...input } } })
const update = (app: TestApp, input: Record<string, unknown>, id = ID) => app.post({ query: UPDATE, variables: { id, input } })

const OPERATIONS: [string, string][] = [
  ['datacenterProviders', '{ datacenterProviders { total } }'],
  ['datacenterProvider', `{ datacenterProvider(id: "${ID}") { id } }`],
  ['createDatacenterProvider', 'mutation { createDatacenterProvider(input: { name: "x" }) { id } }'],
  ['updateDatacenterProvider', `mutation { updateDatacenterProvider(id: "${ID}", input: {}) { id } }`],
  ['deleteDatacenterProvider', `mutation { deleteDatacenterProvider(id: "${ID}") }`]
]

describe('every operation of the datacenter provider module', () => {
  it.each(OPERATIONS)('%s needs the session: nothing reaches PostgreSQL without one', async (_name, query) => {
    const app = await start()
    const response = await app.post({ query }, { authorization: `Bearer ${TOKEN.replace('access:', 'refresh:')}` })

    expect(response.status).toBe(498)
    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('reading datacenter providers', () => {
  it('lists a page by name, with the total of all matches', async () => {
    const app = await start()
    const response = await app.post({ query: `{ datacenterProviders { total items { ${FIELDS} } } }` })

    expect(response.json()).toEqual({ data: { datacenterProviders: { total: 7, items: [ANSWER] } } })
    expect(app.fakeDb.statements).toContain(
      `select * from ${PROVIDERS} order by lower("name") asc nulls last, "id" asc limit $1 offset $2`
    )
    expect(app.fakeDb.statements).toContain(`select count(*) as "total" from ${PROVIDERS}`)
  })

  it('searches the name, the website and the user name with one escaped pattern', async () => {
    const app = await start()

    await app.post({ query: '{ datacenterProviders(search: " a_b ") { total items { id } } }' })

    for (const { sql, parameters } of app.fakeDb.queries) {
      expect(sql).toContain('"name" ilike $1 or "website_url" ilike $2 or "username" ilike $3')
      expect(parameters.slice(0, 3)).toEqual(['%a\\_b%', '%a\\_b%', '%a\\_b%'])
    }
  })

  it('answers one provider by its id, and NOT_FOUND when there is none', async () => {
    const some = await start()

    expect((await some.post({ query: `{ datacenterProvider(id: "${ID}") { ${FIELDS} } }` })).json()).toEqual({
      data: { datacenterProvider: ANSWER }
    })
    expect(some.fakeDb.queries).toEqual([{ sql: `select * from ${PROVIDERS} where "id" = $1`, parameters: [ID] }])
    await some.stop()

    const none = await start({ found: false })

    expect(errorCodes(await none.post({ query: `{ datacenterProvider(id: "${ID}") { id } }` }))).toEqual(['NOT_FOUND'])
  })
})

describe('createDatacenterProvider', () => {
  it('stores the password as a secret and the provider that points at it, in one transaction', async () => {
    const app = await start({ idSecret: NEW_SECRET })
    const response = await create(app, { websiteUrl: 'https://hetzner.example', username: 'ada', password: FAKE })

    expect(response.json()).toEqual({ data: { createDatacenterProvider: { ...ANSWER, secretId: NEW_SECRET } } })
    expect(sent(app, /^insert into "qpanel"."secret" /u).parameters.slice(0, 2)).toEqual([
      NEW_SECRET,
      'datacenter_provider.password'
    ])
    expect(sent(app, /^insert into "qpanel"."datacenter_provider" /u)).toEqual({
      sql: `insert into ${PROVIDERS} ("website_url", "username", "name", "id_secret") values ($1, $2, $3, $4) returning *`,
      parameters: ['https://hetzner.example', 'ada', 'Hetzner', NEW_SECRET]
    })
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
    expectNoPlaintext(app, response, FAKE)
  })

  it('writes no secret for a provider with a name alone', async () => {
    const app = await start({ idSecret: null })

    await create(app, {})

    expect(app.fakeDb.queries).toEqual([
      { sql: `insert into ${PROVIDERS} ("name", "id_secret") values ($1, $2) returning *`, parameters: ['Hetzner', null] }
    ])
  })

  it('answers a taken name as CONFLICT, rolls the secret back and leaves the password out', async () => {
    const app = await start({
      failsOn: /^insert into "qpanel"."datacenter_provider"/u,
      failure: Object.assign(new Error('duplicate'), { code: '23505' })
    })
    const response = await create(app, { password: FAKE })

    expect(errorCodes(response)).toEqual(['CONFLICT'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
    expectNoPlaintext(app, response, FAKE)
  })
})

describe('updateDatacenterProvider', () => {
  const current = `select "id_secret" from ${PROVIDERS} where "id" = $1 for update`

  it('locks the provider, sets only what is named, and leaves the password alone', async () => {
    const app = await start()
    const response = await update(app, { username: ' grace ' })

    expect(response.json()).toEqual({ data: { updateDatacenterProvider: ANSWER } })
    expect(app.fakeDb.queries).toEqual([
      { sql: current, parameters: [ID] },
      {
        sql: `update ${PROVIDERS} set "username" = $1, "updated_at" = now() where "id" = $2 returning *`,
        parameters: ['grace', ID]
      }
    ])
  })

  it('re-encrypts the password in place when there is one', async () => {
    const app = await start()
    const response = await update(app, { password: FAKE })

    expect(sent(app, /^update "qpanel"."secret" /u).parameters).toContain(SECRET)
    expect(sent(app, /^update "qpanel"."datacenter_provider" /u).sql).toBe(
      `update ${PROVIDERS} set "updated_at" = now() where "id" = $1 returning *`
    )
    expectNoPlaintext(app, response, FAKE)
  })

  it('stores a first password as a new secret the provider then points at', async () => {
    const app = await start({ idSecret: null })

    await update(app, { password: FAKE })

    expect(sent(app, /^update "qpanel"."datacenter_provider" /u)).toEqual({
      sql: `update ${PROVIDERS} set "id_secret" = $1, "updated_at" = now() where "id" = $2 returning *`,
      parameters: [NEW_SECRET, ID]
    })
  })

  it('removes the password with null: the pointer first, then the secret', async () => {
    const app = await start()

    await update(app, { password: null })

    expect(app.fakeDb.queries.slice(1)).toEqual([
      {
        sql: `update ${PROVIDERS} set "id_secret" = $1, "updated_at" = now() where "id" = $2 returning *`,
        parameters: [null, ID]
      },
      { sql: 'delete from "qpanel"."secret" where "id" = $1', parameters: [SECRET] }
    ])
  })

  it('answers NOT_FOUND for a provider that is not there, and writes nothing', async () => {
    const app = await start({ found: false })

    expect(errorCodes(await update(app, { password: FAKE }))).toEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toEqual([current])
  })
})

describe('deleteDatacenterProvider', () => {
  it('deletes by id and answers true: the secret goes with the row, by the database trigger', async () => {
    const app = await start()

    expect((await app.post({ query: DELETE, variables: { id: ID } })).json()).toEqual({
      data: { deleteDatacenterProvider: true }
    })
    expect(app.fakeDb.queries).toEqual([{ sql: `delete from ${PROVIDERS} where "id" = $1 returning "id"`, parameters: [ID] }])
  })

  it('answers NOT_FOUND when there is none, and CONFLICT while a datacenter names it', async () => {
    const none = await start({ found: false })

    expect(errorCodes(await none.post({ query: DELETE, variables: { id: ID } }))).toEqual(['NOT_FOUND'])
    await none.stop()

    const used = await start({ failsOn: /./u, failure: Object.assign(new Error('restrict'), { code: '23001' }) })

    expect(errorCodes(await used.post({ query: DELETE, variables: { id: ID } }))).toEqual(['CONFLICT'])
  })
})
