import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * Every column filter and every sort field of every list against the real PostgreSQL: that the SQL they make is SQL the schema takes.
 * What each condition is, and with which parameters, is `test/unit/listFilters.test.mts`'s. Nothing is written but the session: the
 * first filter of each list is a text no row has, so every answer is empty. The Redis cluster is reached as `qpanel_dev`.
 */
const NOTHING = newRunPrefix()

let service: LiveService
let authorization: string

beforeAll(async () => {
  service = await startLiveService()
  authorization = (await service.login()).authorization
})

afterAll(async () => {
  await service.stop()
})

const DAYS = '{ from: "2026-01-01", to: "2026-12-31" }'
const RANGE = '{ min: 0, max: 10 }'

/** A list, a filter with every one of its fields, and every one of its sort fields. */
const LISTS: readonly (readonly [string, string, readonly string[]])[] = [
  ['registrars', `name: $text, websiteUrl: "a", createdAt: ${DAYS}`, ['NAME', 'WEBSITE_URL', 'CREATED_AT', 'UPDATED_AT']],
  [
    'clients',
    `legalName: $text, tradingName: "a", city: "a", email: "a", archived: false, createdAt: ${DAYS}`,
    ['LEGAL_NAME', 'TRADING_NAME', 'CITY', 'EMAIL', 'STATUS', 'CREATED_AT', 'UPDATED_AT']
  ],
  [
    'domains',
    `name: $text, registrarName: "a", clientName: "a", expiresOn: ${DAYS}, daysToExpiry: ${RANGE}, priceCents: ${RANGE}`,
    ['NAME', 'REGISTRAR_NAME', 'CLIENT_NAME', 'EXPIRES_ON', 'PRICE_CENTS', 'CREATED_AT', 'UPDATED_AT']
  ],
  [
    'datacenters',
    `name: $text, providerName: "a", region: "a", geoRegion: "a", createdAt: ${DAYS}`,
    ['NAME', 'PROVIDER', 'REGION', 'GEO_REGION', 'CREATED_AT', 'UPDATED_AT']
  ],
  [
    'datacenterProviders',
    `name: $text, websiteUrl: "a", username: "a", hasPassword: true, createdAt: ${DAYS}`,
    ['NAME', 'WEBSITE_URL', 'USERNAME', 'HAS_PASSWORD', 'CREATED_AT', 'UPDATED_AT']
  ],
  [
    'servers',
    `name: $text, datacenterName: "a", isoImage: "a", cpuCount: ${RANGE}, ramGb: ${RANGE}, diskGb: ${RANGE}, createdAt: ${DAYS}`,
    ['NAME', 'DATACENTER_NAME', 'ISO_IMAGE', 'CPU_COUNT', 'RAM_GB', 'DISK_GB', 'CREATED_AT', 'UPDATED_AT']
  ],
  [
    'dbInstances',
    `name: $text, engine: MONGODB, topology: STANDALONE, datacenter: "a", environment: STAGING, nodeCount: ${RANGE}, createdAt: ${DAYS}`,
    ['NAME', 'ENGINE', 'TOPOLOGY', 'DATACENTERS', 'ENVIRONMENTS', 'NODE_COUNT', 'CREATED_AT', 'UPDATED_AT']
  ],
  ['auditEvents', `action: $text, about: "a", ip: "1", occurredAt: ${DAYS}`, ['OCCURRED_AT', 'ACTION', 'ENTITY', 'IP']]
]

describe('the column filters and sorts of every list, for real', () => {
  it.each(LISTS)('are SQL PostgreSQL takes: %s', async (list, filter, fields) => {
    const sort = fields.map((field) => `{ field: ${field} }`).join(', ')
    const query = `query ($text: String) { ${list}(filter: { ${filter} }, sort: [${sort}]) { total } }`

    const answer = await gql(service, authorization, query, { text: NOTHING })

    expect(answer.errors).toBeUndefined()
    expect(answer.data).toEqual({ [list]: { total: 0 } })
  })
})
