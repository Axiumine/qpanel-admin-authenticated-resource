import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'

/**
 * The subdomain operations and the tree read (`Domain.subdomains`) over the real Koa and Apollo stack and a fake PostgreSQL: the SQL
 * each one sends, the order of the checks, what the service says to the client.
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
const SECOND = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0001'
const THIRD = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0002'
const DOMAIN_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0009'
const CREATED = new Date('2026-11-28T10:00:00.123Z')
const UPDATED = new Date('2026-11-28T11:30:00.456Z')

const DOMAIN_ROW = {
  id: DOMAIN_ID,
  name: 'xn--mller-kva.de',
  id_registrar: ID,
  id_client: ID,
  expires_on: '2026-12-27',
  price_cents: 1500,
  invoice_frequency: 'annual',
  payment_terms_days: 30,
  auto_renew: false,
  notes: null,
  created_at: CREATED,
  updated_at: UPDATED,
  registrar_name: 'OVH',
  client_name: 'Acme'
}

function subdomainRow(id: string, label: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    id_domain: DOMAIN_ID,
    label,
    environment: 'staging',
    notes: 'a note',
    created_at: CREATED,
    updated_at: UPDATED,
    ...extra
  }
}

function serviceRow(id: string, idSubdomain: string, name: string): Record<string, unknown> {
  return {
    id,
    id_subdomain: idSubdomain,
    name,
    port: 443,
    id_server: null,
    host: null,
    price_cents: null,
    invoice_frequency: null,
    payment_terms_days: null,
    notes: null,
    created_at: CREATED,
    updated_at: UPDATED
  }
}

/** What the fake PostgreSQL answers: the first entry whose pattern the statement matches, no rows when none does. */
function answering(...entries: [RegExp, Record<string, unknown>[]][]): (sql: string) => Record<string, unknown>[] {
  return (sql) => entries.find(([pattern]) => pattern.test(sql))?.[1] ?? []
}

/** `select domain`, `insert subdomain`: the verb and the table of every statement, to compare the order of what was sent. */
function steps(app: TestApp): string[] {
  return app.fakeDb.statements.map((sql) => {
    const table = /(?:from|into|update) "qpanel"\."(\w+)"/u.exec(sql)?.[1]

    return `${sql.split(' ')[0]} ${table}`
  })
}

const DOMAIN_JOINED = /left join "qpanel"."registrar"/u
const DOMAIN_NAME = /^select "name", "kind" from "qpanel"."domain"/u
const CURRENT = /^select "qpanel"."domain"."name" as "domain_name" from "qpanel"."subdomain"/u
const SUBDOMAINS = /^select \* from "qpanel"."subdomain"/u
const SERVICES = /^select \* from "qpanel"."service"/u
const INSERT = /^insert into "qpanel"."subdomain"/u
const UPDATE = /^update "qpanel"."subdomain"/u

const FIELDS = 'id idDomain label fqdn unicodeFqdn environment notes createdAt updatedAt'
const EXPECTED = {
  id: ID,
  idDomain: DOMAIN_ID,
  label: 'api',
  fqdn: 'api.xn--mller-kva.de',
  unicodeFqdn: 'api.müller.de',
  environment: 'STAGING',
  notes: 'a note',
  createdAt: '2026-11-28T10:00:00.123Z',
  updatedAt: '2026-11-28T11:30:00.456Z'
}
const CREATE = `mutation ($input: SubdomainInput!) { createSubdomain(input: $input) { ${FIELDS} } }`
const UPDATE_MUTATION = `mutation ($id: ID!, $input: SubdomainUpdateInput!) { updateSubdomain(id: $id, input: $input) { ${FIELDS} } }`

/** Every operation of the module, with variables that pass every check, so that a refusal can only be the session's. */
const OPERATIONS: [string, string][] = [
  ['Domain.subdomains', `{ domain(id: "${ID}") { subdomains { id } } }`],
  ['createSubdomain', `mutation { createSubdomain(input: { idDomain: "${ID}", label: "api" }) { id } }`],
  ['updateSubdomain', `mutation { updateSubdomain(id: "${ID}", input: {}) { id } }`],
  ['deleteSubdomain', `mutation { deleteSubdomain(id: "${ID}") }`]
]

describe('every operation of the subdomain module', () => {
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

describe('Domain.subdomains over a fake PostgreSQL', () => {
  const tree = answering(
    [DOMAIN_JOINED, [DOMAIN_ROW]],
    [
      SUBDOMAINS,
      [subdomainRow(ID, 'api'), subdomainRow(SECOND, 'www', { environment: null, notes: null }), subdomainRow(THIRD, 'bare')]
    ],
    [
      SERVICES,
      [
        serviceRow('0190aaaa-bbbb-7ccc-8ddd-eeeeffff00a1', ID, 'nginx'),
        serviceRow('0190aaaa-bbbb-7ccc-8ddd-eeeeffff00a2', SECOND, 'redis'),
        serviceRow('0190aaaa-bbbb-7ccc-8ddd-eeeeffff00a3', ID, 'node')
      ]
    ]
  )

  it('reads the whole tree in one statement per level and one for the credentials, and gives each subdomain its services', async () => {
    const app = await start({ db: { rows: tree } })
    const response = await app.post({
      query: `{ domain(id: "${DOMAIN_ID}") { id subdomains { ${FIELDS} services { id idSubdomain name port } } } }`
    })
    const subdomains = (response.json() as { data: { domain: { subdomains: Record<string, unknown>[] } } }).data.domain
      .subdomains

    expect(steps(app)).toEqual(['select domain', 'select subdomain', 'select service', 'select service_credential'])
    expect(subdomains.map((subdomain) => [subdomain['label'], subdomain['environment'], subdomain['notes']])).toEqual([
      ['api', 'STAGING', 'a note'],
      ['www', null, null],
      ['bare', 'STAGING', 'a note']
    ])
    expect(subdomains[0]).toMatchObject({ ...EXPECTED, fqdn: 'api.xn--mller-kva.de', unicodeFqdn: 'api.müller.de' })
    expect(subdomains.map((subdomain) => (subdomain['services'] as { name: string }[]).map((service) => service.name))).toEqual([
      ['nginx', 'node'],
      ['redis'],
      []
    ])
    expect(
      subdomains.map((subdomain) => (subdomain['services'] as { idSubdomain: string }[]).map((service) => service.idSubdomain))
    ).toEqual([[ID, ID], [SECOND], []])
  })

  it('asks for the subdomains by domain and label, and for all the services at once, by name', async () => {
    const app = await start({ db: { rows: tree } })

    await app.post({ query: `{ domain(id: "${DOMAIN_ID}") { subdomains { id } } }` })

    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'select * from "qpanel"."subdomain" where "id_domain" = $1 order by "label", "id"',
      parameters: [DOMAIN_ID]
    })
    expect(app.fakeDb.queries[2]).toEqual({
      sql: 'select * from "qpanel"."service" where "id_subdomain" in ($1, $2, $3) order by lower("name"), "id"',
      parameters: [ID, SECOND, THIRD]
    })
  })

  it('reads the servers of all the services in one statement, and gives each service its own', async () => {
    const WEB = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0051'
    const DB1 = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0052'
    const server = (id: string, name: string) => ({
      id,
      id_datacenter: ID,
      name,
      notes: null,
      created_at: CREATED,
      updated_at: UPDATED,
      datacenter_name: 'Hetzner'
    })
    const app = await start({
      db: {
        rows: answering(
          [DOMAIN_JOINED, [DOMAIN_ROW]],
          [SUBDOMAINS, [subdomainRow(ID, 'api'), subdomainRow(SECOND, 'www')]],
          [
            SERVICES,
            [
              { ...serviceRow('0190aaaa-bbbb-7ccc-8ddd-eeeeffff00a1', ID, 'nginx'), id_server: WEB, host: '10.0.0.1' },
              serviceRow('0190aaaa-bbbb-7ccc-8ddd-eeeeffff00a2', ID, 'cron'),
              { ...serviceRow('0190aaaa-bbbb-7ccc-8ddd-eeeeffff00a3', SECOND, 'mongo'), id_server: DB1 },
              { ...serviceRow('0190aaaa-bbbb-7ccc-8ddd-eeeeffff00a4', SECOND, 'node'), id_server: WEB }
            ]
          ],
          [/^select "qpanel"."server"\.\*/u, [server(WEB, 'web1'), server(DB1, 'db1')]]
        )
      }
    })
    const response = await app.post({
      query: `{ domain(id: "${DOMAIN_ID}") { subdomains { services { name host server { name datacenterName } } } } }`
    })
    const hetzner = (name: string) => ({ name, datacenterName: 'Hetzner' })

    expect(response.json()).toEqual({
      data: {
        domain: {
          subdomains: [
            {
              services: [
                { name: 'nginx', host: '10.0.0.1', server: hetzner('web1') },
                { name: 'cron', host: null, server: null }
              ]
            },
            {
              services: [
                { name: 'mongo', host: null, server: hetzner('db1') },
                { name: 'node', host: null, server: hetzner('web1') }
              ]
            }
          ]
        }
      }
    })
    expect(steps(app)).toEqual([
      'select domain',
      'select subdomain',
      'select service',
      'select server',
      'select service_credential'
    ])
    expect(app.fakeDb.queries[3]?.parameters).toEqual([WEB, DB1, WEB])
  })

  it('asks for no services when the domain has no subdomain, and for no subdomain when the query does not ask', async () => {
    const app = await start({ db: { rows: answering([DOMAIN_JOINED, [DOMAIN_ROW]]) } })

    expect((await app.post({ query: `{ domain(id: "${DOMAIN_ID}") { subdomains { id } } }` })).json()).toEqual({
      data: { domain: { subdomains: [] } }
    })
    expect(steps(app)).toEqual(['select domain', 'select subdomain'])

    await app.post({ query: `{ domain(id: "${DOMAIN_ID}") { id } }` })

    expect(steps(app)).toEqual(['select domain', 'select subdomain', 'select domain'])
  })
})

describe('Mutation.createSubdomain over a fake PostgreSQL', () => {
  const created = answering([DOMAIN_NAME, [{ name: 'xn--mller-kva.de' }]], [INSERT, [subdomainRow(ID, 'api')]])

  it('refuses a priced service under a LAN website before anything is written, and takes one with no price', async () => {
    const app = await start({
      db: { rows: answering([DOMAIN_NAME, [{ name: 'app.example.lan', kind: 'lan' }]], [INSERT, [subdomainRow(ID, 'api')]]) }
    })
    const create = `mutation ($input: SubdomainInput!) { createSubdomain(input: $input) { id } }`
    const billing = { priceCents: 100, invoiceFrequency: 'MONTHLY', paymentTermsDays: 30 }
    const refused = await app.post({
      query: create,
      variables: { input: { idDomain: DOMAIN_ID, label: 'api', services: [{ name: 'free' }, { name: 'paid', ...billing }] } }
    })

    expect(refused.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(steps(app)).toEqual(['select domain'])

    const taken = await app.post({
      query: create,
      variables: { input: { idDomain: DOMAIN_ID, label: 'api', services: [{ name: 'free' }] } }
    })

    expect(taken.json()).toEqual({ data: { createSubdomain: { id: ID } } })
    expect(steps(app)).toContain('insert service')
  })

  it('takes a priced service under a public domain, which has invoicing', async () => {
    const app = await start({
      db: { rows: answering([DOMAIN_NAME, [{ name: 'xn--mller-kva.de', kind: 'public' }]], [INSERT, [subdomainRow(ID, 'api')]]) }
    })
    const response = await app.post({
      query: `mutation ($input: SubdomainInput!) { createSubdomain(input: $input) { id } }`,
      variables: {
        input: {
          idDomain: DOMAIN_ID,
          label: 'api',
          services: [{ name: 'paid', priceCents: 100, invoiceFrequency: 'MONTHLY', paymentTermsDays: 30 }]
        }
      }
    })

    expect(response.json()).toEqual({ data: { createSubdomain: { id: ID } } })
    expect(steps(app)).toContain('insert service')
  })

  it('looks the domain up, checks the label against its name, inserts the A-label and answers the FQDN', async () => {
    const app = await start({ db: { rows: created } })
    const response = await app.post({
      query: CREATE,
      variables: { input: { idDomain: DOMAIN_ID, label: ' API ', environment: 'STAGING', notes: ' a note ' } }
    })

    expect(response.json()).toEqual({ data: { createSubdomain: EXPECTED } })
    expect(steps(app)).toEqual(['select domain', 'insert subdomain'])
    expect(app.fakeDb.queries[0]?.parameters).toEqual([DOMAIN_ID])
    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'insert into "qpanel"."subdomain" ("environment", "notes", "label", "id_domain") values ($1, $2, $3, $4) returning *',
      parameters: ['staging', 'a note', 'api', DOMAIN_ID]
    })
  })

  it('leaves out the environment and the notes it is not given, and stores an IDN label as its A-label', async () => {
    const app = await start({ db: { rows: created } })

    await app.post({ query: CREATE, variables: { input: { idDomain: DOMAIN_ID, label: 'Müller' } } })

    expect(app.fakeDb.queries[1]).toEqual({
      sql: 'insert into "qpanel"."subdomain" ("label", "id_domain") values ($1, $2) returning *',
      parameters: ['xn--mller-kva', DOMAIN_ID]
    })
  })

  it('writes a null environment as null', async () => {
    const app = await start({ db: { rows: created } })

    await app.post({ query: CREATE, variables: { input: { idDomain: DOMAIN_ID, label: 'api', environment: null } } })

    expect(app.fakeDb.queries[1]?.parameters).toEqual([null, 'api', DOMAIN_ID])
  })

  it('answers NOT_FOUND for a domain that is not there, and inserts nothing', async () => {
    const app = await start()
    const response = await app.post({ query: CREATE, variables: { input: { idDomain: DOMAIN_ID, label: 'api' } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    expect(steps(app)).toEqual(['select domain'])
  })

  it('answers NOT_FOUND for a domain id that is not a UUID, without asking PostgreSQL', async () => {
    const app = await start()
    const response = await app.post({ query: CREATE, variables: { input: { idDomain: 'nope', label: 'api' } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'NOT_FOUND' } }] })
    expect(app.fakeDb.statements).toEqual([])
  })

  it('refuses a label that is not one, after finding the domain, and inserts nothing', async () => {
    const app = await start({ db: { rows: created } })

    for (const label of ['', '  ', '_dmarc', 'a..b', '-a', 'a b', '*', `${'a'.repeat(64)}`]) {
      expect(
        (await app.post({ query: CREATE, variables: { input: { idDomain: DOMAIN_ID, label } } })).json(),
        label
      ).toMatchObject({
        errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
      })
    }

    expect(app.fakeDb.statements.every((sql) => sql.startsWith('select'))).toBe(true)
  })

  it('refuses a label that makes the FQDN too long for the domain it is under', async () => {
    const long = `${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.com`
    const app = await start({ db: { rows: answering([DOMAIN_NAME, [{ name: long }]], [INSERT, [subdomainRow(ID, 'a')]]) } })

    expect(
      (await app.post({ query: CREATE, variables: { input: { idDomain: DOMAIN_ID, label: 'a'.repeat(58) } } })).json()
    ).toMatchObject({
      errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
    })
    expect(
      (await app.post({ query: CREATE, variables: { input: { idDomain: DOMAIN_ID, label: 'a'.repeat(57) } } })).json()
    ).not.toHaveProperty('errors')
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
        failure: Object.assign(new Error('duplicate key value violates "subdomain_id_domain_label_unique"'), { code })
      }
    })
    const response = await app.post({ query: CREATE, variables: { input: { idDomain: DOMAIN_ID, label: 'api' } } })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: expected } }] })
    expect(response.text).not.toContain('subdomain_id_domain_label_unique')
    expect(app.reported).toEqual([])
  })

  it('answers the services of the subdomain it made, from a statement of their own and only when asked', async () => {
    const app = await start({
      db: {
        rows: answering(
          [DOMAIN_NAME, [{ name: 'example.com' }]],
          [INSERT, [subdomainRow(ID, 'api')]],
          [SERVICES, [serviceRow(SECOND, ID, 'nginx')]]
        )
      }
    })
    const response = await app.post({
      query: `mutation { createSubdomain(input: { idDomain: "${DOMAIN_ID}", label: "api" }) { id services { id name } } }`
    })

    expect(response.json()).toEqual({ data: { createSubdomain: { id: ID, services: [{ id: SECOND, name: 'nginx' }] } } })
    expect(steps(app)).toEqual(['select domain', 'insert subdomain', 'select service', 'select service_credential'])
    expect(app.fakeDb.queries[2]?.parameters).toEqual([ID])
  })

  it('answers no service for a subdomain that has none, and asks for no server or credential', async () => {
    const app = await start({
      db: { rows: answering([DOMAIN_NAME, [{ name: 'example.com' }]], [INSERT, [subdomainRow(ID, 'api')]]) }
    })
    const response = await app.post({
      query: `mutation { createSubdomain(input: { idDomain: "${DOMAIN_ID}", label: "api" }) { services { id } } }`
    })

    expect(response.json()).toEqual({ data: { createSubdomain: { services: [] } } })
    expect(steps(app)).toEqual(['select domain', 'insert subdomain', 'select service'])
  })
})

describe('Mutation.updateSubdomain over a fake PostgreSQL', () => {
  const updated = answering([CURRENT, [{ domain_name: 'xn--mller-kva.de' }]], [UPDATE, [subdomainRow(ID, 'api')]])

  it('reads the domain name, sets what the input names, touches updated_at and answers the FQDN', async () => {
    const app = await start({ db: { rows: updated } })
    const response = await app.post({
      query: UPDATE_MUTATION,
      variables: { id: ID, input: { label: ' API ', environment: 'PRODUCTION', notes: null } }
    })

    expect(response.json()).toEqual({ data: { updateSubdomain: EXPECTED } })
    expect(app.fakeDb.queries).toEqual([
      {
        sql: 'select "qpanel"."domain"."name" as "domain_name" from "qpanel"."subdomain" inner join "qpanel"."domain" on "qpanel"."domain"."id" = "qpanel"."subdomain"."id_domain" where "qpanel"."subdomain"."id" = $1',
        parameters: [ID]
      },
      {
        sql: 'update "qpanel"."subdomain" set "environment" = $1, "notes" = $2, "label" = $3, "updated_at" = now() where "id" = $4 returning *',
        parameters: ['production', null, 'api', ID]
      }
    ])
  })

  it('touches updated_at for an input that names nothing, and clears the environment with null', async () => {
    const app = await start({ db: { rows: updated } })

    await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: {} } })
    await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { environment: null } } })

    expect(app.fakeDb.queries[1]?.sql).toBe('update "qpanel"."subdomain" set "updated_at" = now() where "id" = $1 returning *')
    expect(app.fakeDb.queries[3]?.sql).toBe(
      'update "qpanel"."subdomain" set "environment" = $1, "updated_at" = now() where "id" = $2 returning *'
    )
    expect(app.fakeDb.queries[3]?.parameters).toEqual([null, ID])
  })

  it('answers NOT_FOUND for a subdomain that is not there, and for an id that is not a UUID without asking PostgreSQL', async () => {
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

  it('answers NOT_FOUND when the row is gone between the read and the update', async () => {
    const app = await start({ db: { rows: answering([CURRENT, [{ domain_name: 'example.com' }]]) } })

    expect((await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: {} } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
  })

  it('refuses a bad label, and a null one, before updating anything', async () => {
    const app = await start({ db: { rows: updated } })

    for (const label of [null, '', '_x', 'a..b']) {
      expect(
        (await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { label } } })).json(),
        String(label)
      ).toMatchObject({
        errors: [{ extensions: { code: 'BAD_USER_INPUT' } }]
      })
    }

    expect(app.fakeDb.statements.every((sql) => sql.startsWith('select'))).toBe(true)
  })

  it('answers CONFLICT for a label taken under the domain', async () => {
    const app = await start({
      db: { rows: updated, failsOn: UPDATE, failure: Object.assign(new Error('duplicate key'), { code: '23505' }) }
    })

    expect((await app.post({ query: UPDATE_MUTATION, variables: { id: ID, input: { label: 'taken' } } })).json()).toMatchObject({
      errors: [{ extensions: { code: 'CONFLICT' } }]
    })
    expect(app.reported).toEqual([])
  })
})

describe('Mutation.deleteSubdomain over a fake PostgreSQL', () => {
  it('deletes by id and answers true', async () => {
    const app = await start({ db: { rows: answering([/^delete from "qpanel"."subdomain"/u, [{ id: ID }]]) } })

    expect((await app.post({ query: `mutation { deleteSubdomain(id: "${ID}") }` })).json()).toEqual({
      data: { deleteSubdomain: true }
    })
    expect(app.fakeDb.queries).toEqual([
      { sql: 'delete from "qpanel"."subdomain" where "id" = $1 returning "id"', parameters: [ID] }
    ])
  })

  it('answers NOT_FOUND for a subdomain that is not there, and for an id that is not a UUID without asking PostgreSQL', async () => {
    const app = await start()

    expect((await app.post({ query: `mutation { deleteSubdomain(id: "${ID}") }` })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toHaveLength(1)
    expect((await app.post({ query: 'mutation { deleteSubdomain(id: "nope") }' })).json()).toMatchObject({
      errors: [{ extensions: { code: 'NOT_FOUND' } }]
    })
    expect(app.fakeDb.statements).toHaveLength(1)
  })
})

describe('the Environment enum', () => {
  it('maps every value both ways', async () => {
    const values = ['development', 'testing', 'staging', 'production']
    const app = await start({
      db: {
        rows: answering(
          [DOMAIN_JOINED, [DOMAIN_ROW]],
          [
            SUBDOMAINS,
            values.map((environment, index) =>
              subdomainRow(`0190aaaa-bbbb-7ccc-8ddd-eeeeffff01${index}0`, `l${index}`, { environment })
            )
          ],
          [SERVICES, []]
        )
      }
    })
    const response = await app.post({ query: `{ domain(id: "${DOMAIN_ID}") { subdomains { environment } } }` })

    expect(response.json()).toEqual({
      data: {
        domain: {
          subdomains: [
            { environment: 'DEVELOPMENT' },
            { environment: 'TESTING' },
            { environment: 'STAGING' },
            { environment: 'PRODUCTION' }
          ]
        }
      }
    })
  })
})
