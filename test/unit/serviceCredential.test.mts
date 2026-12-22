import { afterEach, describe, expect, it } from 'vitest'

import {
  readCredentialUrl,
  readServiceCredentialCreate,
  readServiceCredentialUpdate
} from '../../src/modules/serviceCredential/input.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'
import { errorCodes, expectNoPlaintext, FAKE, RING } from '../support/vault.mts'

/** The service credential operations over the real Koa and Apollo stack and a fake PostgreSQL, and their input rules. */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

type Rows = (sql: string) => Record<string, unknown>[]

async function start(rows: Rows = () => [], failsOn?: RegExp, failure?: unknown): Promise<TestApp> {
  running = await startTestApp({
    db: { rows, ...(failsOn === undefined ? {} : { failsOn, failure }) },
    masterKeyRing: RING
  })

  return running
}

const ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000'
const SERVICE_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const SECRET_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
const SUBDOMAIN_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0003'
const WHEN = new Date('2026-12-21T10:00:00.000Z')

const CREDENTIAL = {
  id: ID,
  id_service: SERVICE_ID,
  kind: 'control_panel',
  label: 'panel',
  url: 'https://panel.example.test/',
  username: 'admin',
  id_secret: SECRET_ID,
  notes: null,
  created_at: WHEN,
  updated_at: WHEN
}

const ANSWER = {
  id: ID,
  idService: SERVICE_ID,
  kind: 'CONTROL_PANEL',
  label: 'panel',
  url: 'https://panel.example.test/',
  username: 'admin',
  secretId: SECRET_ID,
  notes: null,
  createdAt: '2026-12-21T10:00:00.000Z',
  updatedAt: '2026-12-21T10:00:00.000Z'
}

const FIELDS = 'id idService kind label url username secretId notes createdAt updatedAt'
const create = (input: string) =>
  `mutation { createServiceCredential(idService: "${SERVICE_ID}", input: ${input}) { ${FIELDS} } }`
const update = (input: string) => `mutation { updateServiceCredential(id: "${ID}", input: ${input}) { ${FIELDS} } }`
const REQUIRED = `{ kind: CONTROL_PANEL, label: " panel ", secret: "${FAKE}" }`

const OPERATIONS: [string, string][] = [
  ['createServiceCredential', create(REQUIRED)],
  ['updateServiceCredential', update('{}')],
  ['deleteServiceCredential', `mutation { deleteServiceCredential(id: "${ID}") }`]
]

const steps = (app: TestApp) =>
  app.fakeDb.statements.map((sql) => {
    const verb = sql.split(' ')[0]
    const table = /(?:from|into|update) "qpanel"\."(\w+)"/u.exec(sql)?.[1] ?? 'uuidv7'

    return `${verb} ${table}${sql.endsWith(' for update') ? ' for update' : ''}`
  })

describe('every operation of the service credential module', () => {
  it.each(OPERATIONS)('%s needs the session: without one nothing reaches PostgreSQL', async (_name, query) => {
    const app = await start()
    const response = await app.post({ query }, { authorization: `Bearer ${TOKEN.replace('access:', 'refresh:')}` })

    expect(response.status).toBe(498)
    expect(app.fakeDb.statements).toEqual([])
  })

  it.each([
    ['createServiceCredential', `mutation { createServiceCredential(idService: "no", input: ${REQUIRED}) { id } }`],
    ['updateServiceCredential', 'mutation { updateServiceCredential(id: "no", input: {}) { id } }'],
    ['deleteServiceCredential', 'mutation { deleteServiceCredential(id: "no") }']
  ])('%s answers NOT_FOUND for an id that is no UUID, with no statement', async (_name, query) => {
    const app = await start()

    expect(errorCodes(await app.post({ query }))).toEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toEqual([])
  })
})

describe('createServiceCredential', () => {
  const creating: Rows = (sql) => {
    if (sql.startsWith('select uuidv7()')) return [{ id: SECRET_ID }]
    if (sql.startsWith('select "id" from "qpanel"."service"')) return [{ id: SERVICE_ID }]

    return sql.startsWith('insert into "qpanel"."service_credential"') ? [CREDENTIAL] : []
  }

  it('checks the service, then stores the secret and the row in one transaction', async () => {
    const app = await start(creating)
    const response = await app.post({
      query: create(
        `{ kind: CONTROL_PANEL, label: " panel ", url: "https://panel.example.test/", username: " admin ", secret: "${FAKE}" }`
      )
    })

    expect(response.json()).toEqual({ data: { createServiceCredential: ANSWER } })
    expect(steps(app)).toEqual(['select service', 'select uuidv7', 'insert secret', 'insert service_credential'])
    expect(app.fakeDb.queries[2]?.parameters[1]).toBe('service_credential.secret')
    expect(app.fakeDb.queries[3]?.parameters).toEqual([
      'control_panel',
      'panel',
      'https://panel.example.test/',
      'admin',
      SERVICE_ID,
      SECRET_ID
    ])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
    expectNoPlaintext(app, response, FAKE)
  })

  it('answers NOT_FOUND for a service that is not there, and stores no secret', async () => {
    const app = await start()
    const response = await app.post({ query: create(REQUIRED) })

    expect(errorCodes(response)).toEqual(['NOT_FOUND'])
    expect(steps(app)).toEqual(['select service'])
    expectNoPlaintext(app, response, FAKE)
  })

  it('leaves no secret behind when the label is taken', async () => {
    const app = await start(
      creating,
      /^insert into "qpanel"."service_credential"/u,
      Object.assign(new Error('x'), { code: '23505' })
    )
    const response = await app.post({ query: create(REQUIRED) })

    expect(errorCodes(response)).toEqual(['CONFLICT'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
    expectNoPlaintext(app, response, FAKE)
  })

  it('refuses a password in the address before any statement', async () => {
    const app = await start()
    const response = await app.post({
      query: create(`{ kind: FTP, label: "a", url: "ftp://ada:${FAKE}@host", secret: "s" }`)
    })

    expect(errorCodes(response)).toEqual(['BAD_USER_INPUT'])
    expect(app.fakeDb.statements).toEqual([])
    expectNoPlaintext(app, response, FAKE)
  })
})

describe('updateServiceCredential', () => {
  const updating: Rows = (sql) => {
    if (sql.startsWith('select "id_secret"')) return [{ id_secret: SECRET_ID }]
    if (sql.startsWith('update "qpanel"."secret"')) return [{ id: SECRET_ID }]

    return [CREDENTIAL]
  }

  it('holds the row, re-encrypts the secret in place and sets what the input names', async () => {
    const app = await start(updating)
    const response = await app.post({ query: update(`{ label: "panel", url: null, secret: "${FAKE}" }`) })

    expect(response.json()).toEqual({ data: { updateServiceCredential: ANSWER } })
    expect(steps(app)).toEqual(['select service_credential for update', 'update secret', 'update service_credential'])
    expect(app.fakeDb.queries[2]?.parameters).toEqual(['panel', null, ID])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
    expectNoPlaintext(app, response, FAKE)
  })

  it('leaves the secret alone when the input names none', async () => {
    const app = await start(updating)

    await app.post({ query: update('{ kind: SFTP, username: null, notes: "n" }') })

    expect(steps(app)).toEqual(['select service_credential for update', 'update service_credential'])
    expect(app.fakeDb.queries[1]?.parameters).toEqual(['sftp', null, 'n', ID])
    expect(app.fakeDb.statements[1]).toContain('"updated_at" = now()')
  })

  it('answers NOT_FOUND for one that is not there', async () => {
    const app = await start()

    expect(errorCodes(await app.post({ query: update('{}') }))).toEqual(['NOT_FOUND'])
    expect(app.fakeDb.transactions).toEqual(['begin', 'rollback'])
  })

  it.each(['{ kind: null }', '{ label: null }', '{ secret: null }', '{ secret: "" }'])(
    'refuses %s before any statement',
    async (input) => {
      const app = await start()

      expect(errorCodes(await app.post({ query: update(input) }))).toEqual(['BAD_USER_INPUT'])
      expect(app.fakeDb.statements).toEqual([])
    }
  )
})

describe('deleteServiceCredential', () => {
  it('deletes the row: the database takes its secret', async () => {
    const app = await start(() => [{ id: ID }])
    const response = await app.post({ query: `mutation { deleteServiceCredential(id: "${ID}") }` })

    expect(response.json()).toEqual({ data: { deleteServiceCredential: true } })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'delete from "qpanel"."service_credential" where "id" = $1 returning "id"', parameters: [ID] }
    ])
  })

  it('answers NOT_FOUND for one that is not there', async () => {
    const app = await start()

    expect(errorCodes(await app.post({ query: `mutation { deleteServiceCredential(id: "${ID}") }` }))).toEqual(['NOT_FOUND'])
  })
})

describe('Service.credentials', () => {
  const service = (id: string, name: string) => ({
    id,
    id_subdomain: SUBDOMAIN_ID,
    name,
    port: null,
    id_server: null,
    host: null,
    price_cents: null,
    invoice_frequency: null,
    payment_terms_days: null,
    notes: null,
    created_at: WHEN,
    updated_at: WHEN
  })

  it('reads its own for a service that did not come out of a tree, by label', async () => {
    const app = await start((sql) => (sql.includes('"qpanel"."service_credential"') ? [CREDENTIAL] : [service(SERVICE_ID, 'a')]))
    const response = await app.post({
      query: `mutation { updateService(id: "${SERVICE_ID}", input: {}) { credentials { ${FIELDS} } } }`
    })

    expect(response.json()).toEqual({ data: { updateService: { credentials: [ANSWER] } } })
    expect(app.fakeDb.queries.at(-1)).toEqual({
      sql: 'select * from "qpanel"."service_credential" where "id_service" in ($1) order by lower("label"), "id"',
      parameters: [SERVICE_ID]
    })
  })

  it('gives each service of a tree its own, from one statement', async () => {
    const app = await start((sql) => {
      if (sql.startsWith('select * from "qpanel"."service_credential"')) return [CREDENTIAL]
      if (sql.startsWith('select * from "qpanel"."service"')) return [service(SERVICE_ID, 'a'), service(ID, 'b')]
      if (sql.startsWith('select * from "qpanel"."subdomain"')) {
        return [
          { id: SUBDOMAIN_ID, id_domain: ID, label: 'www', environment: null, notes: null, created_at: WHEN, updated_at: WHEN }
        ]
      }

      return [{ id: ID, name: 'example.com', expires_on: '2027-01-01', created_at: WHEN, updated_at: WHEN }]
    })
    const response = await app.post({
      query: `{ domain(id: "${ID}") { subdomains { services { name credentials { label } } } } }`
    })

    expect(response.json()).toEqual({
      data: {
        domain: {
          subdomains: [
            {
              services: [
                { name: 'a', credentials: [{ label: 'panel' }] },
                { name: 'b', credentials: [] }
              ]
            }
          ]
        }
      }
    })
    expect(app.fakeDb.statements.filter((sql) => sql.includes('"qpanel"."service_credential"'))).toHaveLength(1)
  })
})

describe('readCredentialUrl', () => {
  it.each([
    'http://host',
    'https://panel.example.test:8443/a?b=c#d',
    'ftp://host/pub',
    'ftps://10.0.0.1',
    'sftp://[2001:db8::1]:22/home',
    'HTTPS://HOST',
    'https://host/path@with-at'
  ])('keeps %s as typed', (url) => {
    expect(readCredentialUrl(` ${url} `)).toBe(url)
  })

  it('is null for a blank text', () => {
    expect(readCredentialUrl('   ')).toBeNull()
  })

  it.each([
    'ssh://host',
    'javascript:alert(1)',
    'host.example.test',
    'https:/host',
    'https://',
    'https:///path',
    'https://user@host',
    'ftp://user:pass@host',
    'https://a\\@host',
    'https://ho st',
    'https://host/a b',
    'https://host:99999',
    'xhttps://host',
    'see https://host'
  ])('refuses %s', (url) => {
    expect(() => readCredentialUrl(url)).toThrow('Invalid input')
  })

  it('takes 2048 characters and no more', () => {
    const url = `https://host/${'a'.repeat(2048 - 'https://host/'.length)}`

    expect(readCredentialUrl(url)).toBe(url)
    expect(() => readCredentialUrl(`${url}a`)).toThrow('Invalid input')
  })
})

describe('the input of a service credential', () => {
  const base = { kind: 'other', label: 'a', secret: ' kept as typed ' } as const

  it('keeps the secret as typed and trims the rest, a blank optional one being null', () => {
    expect(readServiceCredentialCreate({ ...base, username: '  ', url: '', notes: ' ' })).toStrictEqual({
      values: { kind: 'other', label: 'a', url: null, username: null, notes: null },
      secret: ' kept as typed '
    })
  })

  it('takes a label of 100 and a username of 128 characters, and no longer', () => {
    expect(
      readServiceCredentialCreate({ ...base, label: 'a'.repeat(100), username: 'b'.repeat(128) }).values.label
    ).toHaveLength(100)
    expect(() => readServiceCredentialCreate({ ...base, label: 'a'.repeat(101) })).toThrow('Invalid input')
    expect(() => readServiceCredentialCreate({ ...base, username: 'b'.repeat(129) })).toThrow('Invalid input')
    expect(() => readServiceCredentialCreate({ ...base, label: ' ' })).toThrow('Invalid input')
  })

  it('writes nothing it is not given in an update', () => {
    expect(readServiceCredentialUpdate({})).toStrictEqual({ values: {}, secret: undefined })
  })
})
