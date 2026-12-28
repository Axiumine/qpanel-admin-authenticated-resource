import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { NOW } from '../support/session.mts'

/**
 * The `filter` argument of every list, over the real Koa and Apollo stack and a fake PostgreSQL: what each field puts in the `WHERE`
 * and with which parameters, what narrows nothing and what is refused before a statement is sent. That PostgreSQL then answers the
 * rows those conditions keep is proved by the integration tests.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

async function start(): Promise<TestApp> {
  running = await startTestApp({ db: { rows: (sql) => (sql.includes('as "total"') ? [{ total: '0' }] : []) } })

  return running
}

/** The condition every list of domains carries, last: its kind, public unless the query says otherwise. */
const KIND = /(?: and )?"qpanel"\."domain"\."kind" = \$\d+$/u

/** The `WHERE` of the statement that counts the matches, and its parameters, without the kind of a list of domains. */
async function whereOf(app: TestApp, query: string): Promise<{ where: string | undefined; parameters: readonly unknown[] }> {
  const before = app.fakeDb.queries.length

  expect((await app.post({ query })).json()).not.toHaveProperty('errors')

  const count = app.fakeDb.queries.slice(before).find(({ sql }) => sql.includes('as "total"'))

  const where = count && / where (.*)$/u.exec(count.sql)?.[1]
  const parameters = count?.parameters ?? []

  if (where === undefined || !KIND.test(where)) return { where, parameters }

  expect(parameters.at(-1)).toBe('public')

  return { where: where.replace(KIND, '') || undefined, parameters: parameters.slice(0, -1) }
}

const DOMAIN = '"qpanel"."domain"'
const SERVER = '"qpanel"."server"'
const INSTANCE = '"qpanel"."db_instance"'
const NODE = '"qpanel"."db_instance_node"'
const ISO = '"qpanel"."iso_image"'
const PROVIDERS = '"qpanel"."datacenter_provider"'
const DISKS = `(select sum("qpanel"."server_disk"."size_gb") as "total_gb" from "qpanel"."server_disk" where "qpanel"."server_disk"."id_server" = ${SERVER}."id")`
const NODE_COUNT = `(select count(*) as "nodes" from ${NODE} where ${NODE}."id_db_instance" = ${INSTANCE}."id")`

const TODAY = new Date(NOW).toISOString().slice(0, 10)

const DAYS = '{ from: "2026-03-01", to: "2026-03-02" }'
const FIRST = new Date('2026-03-01T00:00:00.000Z')
const AFTER = new Date('2026-03-03T00:00:00.000Z')

/** A range of days over a `timestamptz` column: from the start of the first one to the start of the day after the last one. */
const instants = (column: string) => `(${column} >= $1 and ${column} < $2)`

type Case = readonly [list: string, filter: string, where: string, parameters: readonly unknown[]]

const CASES: readonly Case[] = [
  ['registrars', 'name: " a_b "', '"name" ilike $1', ['%a\\_b%']],
  ['registrars', 'websiteUrl: "example"', '"website_url" ilike $1', ['%example%']],
  ['registrars', `createdAt: ${DAYS}`, instants('"created_at"'), [FIRST, AFTER]],
  ['registrars', 'createdAt: { from: "2026-03-01" }', '"created_at" >= $1', [FIRST]],
  ['registrars', 'createdAt: { to: "2026-03-02", from: "" }', '"created_at" < $1', [AFTER]],
  ['registrars', 'createdAt: { from: "2026-03-01" }, name: "acme"', '"name" ilike $1 and "created_at" >= $2', ['%acme%', FIRST]],

  ['clients', 'legalName: "acme"', '"legal_name" ilike $1', ['%acme%']],
  ['clients', 'tradingName: "acme"', '"trading_name" ilike $1', ['%acme%']],
  ['clients', 'city: "Rome"', '"city" ilike $1', ['%Rome%']],
  ['clients', 'email: "@example.com"', '"email" ilike $1', ['%@example.com%']],
  ['clients', 'archived: true', '"archived_at" is not null', []],
  ['clients', 'archived: false', '"archived_at" is null', []],
  ['clients', `createdAt: ${DAYS}`, instants('"created_at"'), [FIRST, AFTER]],

  ['domains', 'name: "acme"', `${DOMAIN}."name" ilike $1`, ['%acme%']],
  ['domains', 'name: "müller.de"', `${DOMAIN}."name" ilike $1`, ['%xn--mller-kva.de%']],
  ['domains', 'registrarName: "acme"', '"qpanel"."registrar"."name" ilike $1', ['%acme%']],
  ['domains', 'clientName: "acme"', '"qpanel"."client"."legal_name" ilike $1', ['%acme%']],
  [
    'domains',
    `expiresOn: ${DAYS}`,
    `(${DOMAIN}."expires_on" >= $1 and ${DOMAIN}."expires_on" <= $2)`,
    ['2026-03-01', '2026-03-02']
  ],
  [
    'domains',
    'daysToExpiry: { min: -1, max: 0 }',
    `(${DOMAIN}."expires_on" - $1::date >= $2 and ${DOMAIN}."expires_on" - $3::date <= $4)`,
    [TODAY, -1, TODAY, 0]
  ],
  [
    'domains',
    'priceCents: { min: 0, max: 1000 }',
    `(${DOMAIN}."price_cents" >= $1 and ${DOMAIN}."price_cents" <= $2)`,
    [0, 1000]
  ],
  ['domains', 'priceCents: { max: 0, min: null }', `${DOMAIN}."price_cents" <= $1`, [0]],

  ['datacenters', 'name: "milan"', '"name" ilike $1', ['%milan%']],
  [
    'datacenters',
    'providerName: "acme"',
    `exists (select ${PROVIDERS}."name" from ${PROVIDERS} where ${PROVIDERS}."id" = "qpanel"."datacenter"."id_datacenter_provider" and ${PROVIDERS}."name" ilike $1)`,
    ['%acme%']
  ],
  ['datacenters', 'region: "eu"', '"region" ilike $1', ['%eu%']],
  ['datacenters', 'geoRegion: "Lombardy"', '"geo_region" ilike $1', ['%Lombardy%']],
  ['datacenters', `createdAt: ${DAYS}`, instants('"created_at"'), [FIRST, AFTER]],

  ['datacenterProviders', 'name: "acme"', '"name" ilike $1', ['%acme%']],
  ['datacenterProviders', 'websiteUrl: "acme"', '"website_url" ilike $1', ['%acme%']],
  ['datacenterProviders', 'username: "root"', '"username" ilike $1', ['%root%']],
  ['datacenterProviders', 'hasPassword: true', '"id_secret" is not null', []],
  ['datacenterProviders', 'hasPassword: false', '"id_secret" is null', []],
  ['datacenterProviders', `createdAt: ${DAYS}`, instants('"created_at"'), [FIRST, AFTER]],

  ['servers', 'name: "web"', `(${SERVER}."name" ilike $1 or ${SERVER}."notes" ilike $2)`, ['%web%', '%web%']],
  ['servers', 'datacenterName: "milan"', '"qpanel"."datacenter"."name" ilike $1', ['%milan%']],
  [
    'servers',
    'isoImage: "debian"',
    `exists (select ${ISO}."name" from ${ISO} where ${ISO}."id" = ${SERVER}."id_iso_image" and ${ISO}."name" ilike $1)`,
    ['%debian%']
  ],
  ['servers', 'cpuCount: { min: 2, max: 8 }', `(${SERVER}."cpu_count" >= $1 and ${SERVER}."cpu_count" <= $2)`, [2, 8]],
  ['servers', 'ramGb: { min: 16 }', `${SERVER}."ram_gb" >= $1`, [16]],
  ['servers', 'diskGb: { max: 100 }', `${DISKS} <= $1`, [100]],
  ['servers', `createdAt: ${DAYS}`, instants(`${SERVER}."created_at"`), [FIRST, AFTER]],

  ['dbInstances', 'name: "main"', `${INSTANCE}."name" ilike $1`, ['%main%']],
  ['dbInstances', 'engine: MONGODB', `${INSTANCE}."engine" = $1`, ['mongodb']],
  ['dbInstances', 'topology: REPLICA_SET', `${INSTANCE}."topology" = $1`, ['replica_set']],
  [
    'dbInstances',
    'datacenter: "milan"',
    `exists (select ${NODE}."id" from ${NODE} inner join "qpanel"."datacenter" on "qpanel"."datacenter"."id" = ${NODE}."id_datacenter" where ${NODE}."id_db_instance" = ${INSTANCE}."id" and "qpanel"."datacenter"."name" ilike $1)`,
    ['%milan%']
  ],
  ['dbInstances', 'environment: STAGING', `$1 = any(${INSTANCE}."environments")`, ['staging']],
  ['dbInstances', 'nodeCount: { min: 3 }', `${NODE_COUNT} >= $1`, [3]],
  ['dbInstances', `createdAt: ${DAYS}`, instants(`${INSTANCE}."created_at"`), [FIRST, AFTER]],

  ['auditEvents', 'action: "login"', '"action" ilike $1', ['%login%']],
  ['auditEvents', 'about: "secret 1"', `concat_ws(' ', "entity_type", "entity_id") ilike $1`, ['%secret 1%']],
  ['auditEvents', 'ip: "10.0."', 'host("ip") ilike $1', ['%10.0.%']],
  ['auditEvents', `occurredAt: ${DAYS}`, instants('"occurred_at"'), [FIRST, AFTER]],
  ['auditEvents', 'action: "login", entityType: "admin"', '"entity_type" = $1 and "action" ilike $2', ['admin', '%login%']]
]

/** Clients leave the archived ones out unless asked, which is a condition of its own: asked for here, so that only the filter shows. */
const query = (list: string, filter: string) =>
  `{ ${list}(${list === 'clients' ? 'includeArchived: true, ' : ''}filter: ${filter}) { total } }`

describe('the column filters of every list', () => {
  it.each(CASES)('keeps in %s what %s says', async (list, filter, where, parameters) => {
    const app = await start()

    expect(await whereOf(app, query(list, `{ ${filter} }`))).toEqual({ where, parameters })
  })

  it('applies with the rest of what narrows a list', async () => {
    const app = await start()

    expect((await whereOf(app, '{ clients(filter: { city: "Rome" }) { total } }')).where).toBe(
      '"archived_at" is null and "city" ilike $1'
    )
  })

  const LISTS = [
    'registrars',
    'clients',
    'domains',
    'datacenters',
    'datacenterProviders',
    'servers',
    'dbInstances',
    'auditEvents'
  ]

  it.each(LISTS)('leaves %s whole with no filter, a null one or an empty one', async (list) => {
    const app = await start()

    for (const filter of ['null', '{}']) {
      expect((await whereOf(app, query(list, filter))).where, filter).toBeUndefined()
    }
  })

  it.each([
    ['registrars', 'name: "   ", websiteUrl: null, createdAt: {}'],
    ['domains', 'name: "", expiresOn: { from: "", to: null }, daysToExpiry: {}, priceCents: null'],
    ['datacenters', 'providerName: " "'],
    ['auditEvents', 'about: "", action: " ", occurredAt: {}']
  ])('narrows nothing in %s for blank values: %s', async (list, filter) => {
    const app = await start()

    expect((await whereOf(app, query(list, `{ ${filter} }`))).where).toBeUndefined()
  })

  it.each([
    ['a date that does not exist', 'registrars', 'createdAt: { from: "2026-02-30" }'],
    ['a text for a date', 'domains', 'expiresOn: { to: "tomorrow" }'],
    ['a time with the date', 'auditEvents', 'occurredAt: { from: "2026-03-01T00:00:00Z" }'],
    ['a text of 201 characters', 'clients', `legalName: "${'x'.repeat(201)}"`]
  ])('refuses %s, before PostgreSQL is asked', async (_label, list, filter) => {
    const app = await start()
    const response = await app.post({ query: query(list, `{ ${filter} }`) })

    expect(response.json()).toMatchObject({ errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] })
    expect(app.fakeDb.statements).toEqual([])
  })
})
