import type { Database, DbEngine, Environment, InvoiceFrequency } from '@axiumine/qpanel-common/db/schema'
import type { SecretPurpose } from '@axiumine/qpanel-common/encryption/secretCipher'
import { type Kysely, sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { utcDate, utcDateAfter, utcYearBefore } from '../../src/input/date.mts'
import { appDatabaseCounts, engineCounts, staleCredentialCounts } from '../../src/modules/stats/grid.mts'
import { readAll, readOne } from '../../src/modules/stats/sql.mts'
import {
  appDatabaseGrid,
  engineAppDatabases,
  engineFigures,
  engineInstances,
  engineVersions,
  expiryCounts,
  globalCounts,
  registrarRevenue,
  revenueTotal,
  staleSecrets,
  topClientRevenue
} from '../../src/modules/stats/statements.mts'
import { acquireStatsLock, type AdminLock, LOCK_HOOK_MS, openTestDatabase } from '../support/db.mts'
import { codesOf, gql } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'
import { expectedByPurpose, expectedGrid } from '../support/stats.mts'
import * as reference from '../support/statsReference.mts'

/**
 * The statistics against the real thing: PostgreSQL as `qpanel_test_app` (the aggregates, the `FILTER` and `BETWEEN` of the expiry
 * windows, the `bigint` widening of a price times twelve, the `LEFT JOIN`s that keep an empty registrar, the `count(distinct …)` of the
 * links) and the Redis cluster as `qpanel_dev` (the session). Never the `admin` row.
 *
 * The figures are global, and `qpanel_test` is shared by every test file and every Stryker worker, so this file is built to be exact
 * anyway:
 *
 * - It holds the statistics lock from its first row to its last, and every row it writes is named `test-stats-…`. A killed run's
 *   leavings carry that name too, and the next run deletes them first, under the lock.
 * - **The service's clock reads 1000-03-01.** No other file has a domain that expires before the year 1000 or in the three months
 *   after it, so no other file's rows move the expiry figures while this one runs. They are checked as the difference between the
 *   figures read before the scene is written and after it, so a row this file did not write cannot count either. The service takes
 *   the clock as an argument; nothing else here depends on it.
 * - The old secrets are counted the same way. The scene's passwords changed around the year 999, long before any real one, and are
 *   deleted with their owners (a killed run's orphans by their date).
 * - A figure that other files' rows move (the count of clients, the instances of an engine) is read two ways inside one
 *   repeatable-read transaction: the service's own statement, and the independent count of `test/support/statsReference.mts`.
 *   The two must be equal, whatever else is in the tables.
 * - The clients, registrars and versions of this file are found by their ids and names in the answers, and checked exactly.
 */
const F = 'test-stats-'
const NOW = Date.UTC(1000, 2, 1, 12)
const TODAY = utcDate(NOW)

/** Every date of the scene, relative to today (1000-03-01): the `D` is for the days after it. */
const DATE = {
  expiredNineDays: '1000-02-20',
  yesterday: '1000-02-28',
  today: TODAY,
  d30: '1000-03-31',
  d31: '1000-04-01',
  d60: '1000-04-30',
  d90: '1000-05-30',
  d91: '1000-05-31',
  far: '1000-12-31'
}

let service: LiveService
let db: Kysely<Database>
let authorization: string
let lock: AdminLock
/** The expiry figures as they were under the lock, before this file wrote its scene. */
let expiryBefore: Expiry
/** The old secrets, read at the same moment. */
let staleBefore: StaleCredentials

beforeAll(async () => {
  lock = await acquireStatsLock()
  db = openTestDatabase()
  service = await startLiveService({ now: () => NOW })
  authorization = (await service.login()).authorization
  await clean()
  ;({ expiry: expiryBefore, staleCredentials: staleBefore } = await globalStats())
  await buildScene()
}, LOCK_HOOK_MS)

afterAll(async () => {
  try {
    await clean()
  } finally {
    await service.stop()
    await db.destroy()
    await lock.release()
  }
})

/** Deletes everything this file's family of names owns, children before the parents that restrict them. */
async function clean() {
  const instances = (await db.selectFrom('dbInstance').select('id').where('name', 'like', `${F}%`).execute()).map(
    (row) => row.id
  )

  if (instances.length > 0) {
    await db.deleteFrom('dbAccount').where('idDbInstance', 'in', instances).execute()
    await db.deleteFrom('appDatabase').where('idDbInstance', 'in', instances).execute()
    await db.deleteFrom('dbInstanceNode').where('idDbInstance', 'in', instances).execute()
  }

  await db.deleteFrom('dbInstance').where('name', 'like', `${F}%`).execute()
  // The trigger deletes the secret of an owner with it: what is left is an orphan of a run killed between the two writes.
  await db
    .deleteFrom('secret')
    .where('valueChangedAt', '<', sql<Date>`${'1001-01-01T00:00:00Z'}::timestamptz`)
    .execute()
  await db.deleteFrom('datacenter').where('name', 'like', `${F}%`).execute()

  const clients = (await db.selectFrom('client').select('id').where('legalName', 'like', `${F}%`).execute()).map((row) => row.id)

  if (clients.length > 0) await db.deleteFrom('domain').where('idClient', 'in', clients).execute()

  await db.deleteFrom('client').where('legalName', 'like', `${F}%`).execute()
  await db.deleteFrom('registrar').where('name', 'like', `${F}%`).execute()
}

async function registrar(slug: string): Promise<string> {
  return (
    await db
      .insertInto('registrar')
      .values({ name: `${F}${slug}` })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id
}

async function client(slug: string, options: { archived?: boolean; id?: string } = {}): Promise<string> {
  const row = await db
    .insertInto('client')
    .values({
      legalName: `${F}${slug}`,
      archivedAt: options.archived === true ? new Date() : null,
      ...(options.id === undefined ? {} : { id: options.id })
    })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

async function domain(
  slug: string,
  idClient: string,
  idRegistrar: string,
  expiresOn: string,
  priceCents: number,
  invoiceFrequency: InvoiceFrequency
): Promise<string> {
  const row = await db
    .insertInto('domain')
    .values({ name: `${F}${slug}.example`, idClient, idRegistrar, expiresOn, priceCents, invoiceFrequency })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

async function subdomain(idDomain: string, label: string, environment: Environment | null = null): Promise<string> {
  return (await db.insertInto('subdomain').values({ idDomain, label, environment }).returning('id').executeTakeFirstOrThrow()).id
}

async function priced(idSubdomain: string, name: string, priceCents: number, invoiceFrequency: InvoiceFrequency) {
  await db.insertInto('service').values({ idSubdomain, name, priceCents, invoiceFrequency, paymentTermsDays: 30 }).execute()
}

async function unpriced(idSubdomain: string, name: string) {
  await db.insertInto('service').values({ idSubdomain, name }).execute()
}

async function datacenter(slug: string): Promise<string> {
  return (
    await db
      .insertInto('datacenter')
      .values({ name: `${F}${slug}`, region: 'rack 1' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id
}

async function instance(
  slug: string,
  engine: DbEngine,
  environments: Environment[],
  version: string | null,
  datacenters: string[]
): Promise<string> {
  const row = await db
    .insertInto('dbInstance')
    .values({ engine, name: `${F}${slug}`, topology: 'standalone', environments, version })
    .returning('id')
    .executeTakeFirstOrThrow()

  for (const [index, idDatacenter] of datacenters.entries()) {
    await db.insertInto('dbInstanceNode').values({ idDbInstance: row.id, idDatacenter, position: index }).execute()
  }

  return row.id
}

async function appDatabase(idDbInstance: string, name: string): Promise<string> {
  return (await db.insertInto('appDatabase').values({ idDbInstance, name }).returning('id').executeTakeFirstOrThrow()).id
}

async function appUser(idAppDatabase: string, username: string): Promise<string> {
  return (await db.insertInto('appDatabaseUser').values({ idAppDatabase, username }).returning('id').executeTakeFirstOrThrow())
    .id
}

async function link(idSubdomain: string, idAppDatabaseUser: string) {
  await db.insertInto('subdomainAppDatabase').values({ idSubdomain, idAppDatabaseUser }).execute()
}

/**
 * A secret whose value last changed at `changed` (text, so that no time zone of this process can move an instant of the year 999),
 * and its id. Its bytes are zeros: the statistics never read one.
 */
async function secret(purpose: SecretPurpose, changed: string): Promise<string> {
  const row = await db
    .insertInto('secret')
    .values({
      purpose,
      ciphertext: Buffer.alloc(1),
      iv: Buffer.alloc(12),
      authTag: Buffer.alloc(16),
      wrappedDek: Buffer.alloc(60),
      keyVersion: 1,
      valueChangedAt: sql<Date>`${changed}::timestamptz`
    })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

async function userPassword(idAppDatabaseUser: string, changed: string) {
  await db
    .updateTable('appDatabaseUser')
    .set({ idSecret: await secret('app_database_user.password', changed) })
    .where('id', '=', idAppDatabaseUser)
    .execute()
}

/** When the scene's passwords last changed, around the instant a year before the service's clock: 0999-03-01 at noon. */
const CHANGED = {
  aMillisecondOverAYear: '0999-03-01T11:59:59.999Z',
  exactlyAYear: '0999-03-01T12:00:00.000Z',
  longAgo: '0998-06-01T00:00:00.000Z',
  aMonthOverAYear: '0999-02-01T00:00:00.000Z',
  aMonthAgo: '1000-02-01T00:00:00.000Z'
}

interface StaleCredentials {
  total: number
  byPurpose: { purpose: string; count: number }[]
}

interface Expiry {
  expired: number
  within30Days: number
  within60Days: number
  within90Days: number
}

/** The ids of the scene, by the names the tests use. */
const ids = {} as Record<string, string>

/** The versions of the scene's instances: unique to this file, so the versions list can be checked exactly. */
const V1 = `${F}18.7`
const V2 = `${F}17.2`
const V3 = `${F}7.2`

/**
 * What the scene holds, and what each client bills (a price times its invoices a year; ONE_OFF is invoiced once and is not yearly):
 *
 * - c1: five domains (1000 monthly, 5000 annual expired 9 days ago, 700 one-off, 300 quarterly, 200 semiannual), three subdomains
 *   (www, api, shop), five services (100 monthly, 400 one-off, 50 annual and two with no price), two notes. Yearly 19850, one-off 1100.
 * - c2: two domains (800 annual, 0 monthly expired yesterday), a subdomain with a service of 77 monthly. Yearly 1724.
 * - archived: one domain, 100 monthly, expiring 91 days from today. Yearly 1200.
 * - t1, t2a, t2b, t3: the biggest revenues of the table, with ids chosen so that the tie between t2a and t2b is broken by id. t1 is
 *   2147483647 monthly, the largest price an `integer` holds, whose twelve months do not fit one. t3 bills a one-off and nothing yearly.
 * - empty: no domain and no note.
 *
 * Three instances of PostgreSQL (production, shared by testing and production, and development), one of Redis. Production has a database with two users, which
 * c1 reaches from two subdomains (the first user from both), and which c2 reaches through its first user; a second database, reached
 * by no one; the shared instance and the Redis one have a database and a user each, which c1 reaches.
 */
async function buildScene() {
  const [r1, r2, r5] = [await registrar('r1'), await registrar('r2'), await registrar('r5')]

  ids['rza'] = await registrar('r-za')
  ids['rzb'] = await registrar('r-zb')
  Object.assign(ids, { r1, r2, r5 })

  const c1 = await client('c1')
  const c2 = await client('c2')
  const archived = await client('archived', { archived: true })

  Object.assign(ids, {
    c1,
    c2,
    archived,
    t1: await client('t1'),
    t2a: await client('t2a', { id: '00000000-0000-7000-8000-00000000a001' }),
    t2b: await client('t2b', { id: '00000000-0000-7000-8000-00000000a002' }),
    t3: await client('t3'),
    empty: await client('empty')
  })

  const d1 = await domain('d1', c1, r1, DATE.today, 1000, 'monthly')

  await domain('d2', c1, r1, DATE.expiredNineDays, 5000, 'annual')
  await domain('d3', c1, r2, DATE.d31, 700, 'one_off')

  const d4 = await domain('d4', c1, r2, DATE.d30, 300, 'quarterly')

  await domain('d5', c1, r2, DATE.d90, 200, 'semiannual')

  const d6 = await domain('d6', c2, r2, DATE.d60, 800, 'annual')

  await domain('d12', c2, r2, DATE.yesterday, 0, 'monthly')
  await domain('d8', archived, r2, DATE.d91, 100, 'monthly')
  await domain('d9', ids['t1'] as string, r5, DATE.far, 2_147_483_647, 'monthly')
  await domain('d10', ids['t2a'] as string, r5, DATE.far, 2_000_000_000, 'annual')
  await domain('d11', ids['t2b'] as string, r5, DATE.far, 2_000_000_000, 'annual')
  await domain('d13', ids['t3'] as string, r5, DATE.far, 2_000_000_000, 'one_off')

  const www = await subdomain(d1, 'www', 'production')
  const api = await subdomain(d1, 'api', 'staging')
  const shop = await subdomain(d4, 'shop')
  const blog = await subdomain(d6, 'blog')

  await priced(www, 'web', 100, 'monthly')
  await priced(www, 'setup', 400, 'one_off')
  await unpriced(www, 'cache')
  await priced(api, 'api', 50, 'annual')
  await unpriced(shop, 'shop')
  await priced(blog, 'blog', 77, 'monthly')

  await db
    .insertInto('clientNote')
    .values([
      { idClient: c1, body: 'first' },
      { idClient: c1, body: 'second' }
    ])
    .execute()

  const dc1 = await datacenter('dc1')
  const dc2 = await datacenter('dc2')
  const pgProduction = await instance('pg-production', 'postgres', ['production'], V1, [dc1, dc2])
  const pgShared = await instance('pg-shared', 'postgres', ['testing', 'production'], V1, [dc1])

  await instance('pg-development', 'postgres', ['development'], V2, [])

  const redis = await instance('redis-development', 'redis', ['development'], V3, [dc2])

  await db
    .insertInto('dbAccount')
    .values([
      {
        idDbInstance: pgProduction,
        username: 'root',
        idSecret: await secret('db_account.password', CHANGED.aMillisecondOverAYear)
      },
      {
        idDbInstance: pgProduction,
        username: 'backup',
        idSecret: await secret('db_account.password', CHANGED.exactlyAYear)
      }
    ])
    .execute()

  const shopDatabase = await appDatabase(pgProduction, 'shop')
  const u1 = await appUser(shopDatabase, 'app')
  const u2 = await appUser(shopDatabase, 'reader')

  await appUser(await appDatabase(pgProduction, 'unlinked'), 'nobody')

  const u3 = await appUser(await appDatabase(pgShared, 'shared'), 'app')
  const u4 = await appUser(await appDatabase(redis, '0'), 'app')

  await link(www, u1)
  await link(api, u1)
  await link(api, u2)
  await link(www, u3)
  await link(shop, u4)
  await link(blog, u1)

  await userPassword(u1, CHANGED.longAgo)
  await userPassword(u2, CHANGED.aMonthOverAYear)
  await userPassword(u3, CHANGED.aMonthAgo)
}

const CLIENT_STATS = `query ($id: ID!) { clientStats(id: $id) {
  domains subdomains services notes
  appDatabases { engine environment databases users }
  yearlyCents oneOffCents
  nextExpiry { domainId domainName expiresOn daysToExpiry }
} }`

const GLOBAL_STATS = `{ globalStats {
  clients { active archived }
  domains subdomains services datacenters
  instances { engine instances nodes }
  appDatabases { engine environment databases users }
  expiry { expired within30Days within60Days within90Days }
  revenue {
    yearlyCents oneOffCents
    byRegistrar { id name domains yearlyCents oneOffCents }
    topClients { id legalName yearlyCents oneOffCents }
  }
  staleCredentials { total byPurpose { purpose count } }
} }`

const ENGINE_STATS = `query ($engine: DbEngine!) { engineStats(engine: $engine) {
  engine instances nodes datacenters accounts clients
  versions { version instances }
  appDatabases { engine environment databases users }
} }`

async function clientStats(id: string) {
  const answer = await gql(service, authorization, CLIENT_STATS, { id })

  expect(answer.errors).toBeUndefined()

  return answer.data?.['clientStats'] as Record<string, unknown>
}

async function globalStats() {
  const answer = await gql(service, authorization, GLOBAL_STATS)

  expect(answer.errors).toBeUndefined()

  return answer.data?.['globalStats'] as {
    clients: { active: number; archived: number }
    domains: number
    subdomains: number
    services: number
    datacenters: number
    instances: { engine: string; instances: number; nodes: number }[]
    appDatabases: { engine: string; environment: string | null; databases: number; users: number }[]
    expiry: Expiry
    staleCredentials: StaleCredentials
    revenue: {
      yearlyCents: number
      oneOffCents: number
      byRegistrar: { id: string; name: string; domains: number; yearlyCents: number; oneOffCents: number }[]
      topClients: { id: string; legalName: string; yearlyCents: number; oneOffCents: number }[]
    }
  }
}

describe('clientStats', () => {
  it('counts what one client has, and bills each price times its invoices a year, the one-off apart', async () => {
    expect(await clientStats(ids['c1'] as string)).toStrictEqual({
      domains: 5,
      subdomains: 3,
      services: 5,
      notes: 2,
      appDatabases: expectedGrid({ 'POSTGRES/PRODUCTION': [1, 2], 'POSTGRES/SHARED': [1, 1], 'REDIS/DEVELOPMENT': [1, 1] }),
      yearlyCents: 19_850,
      oneOffCents: 1100,
      nextExpiry: {
        domainId: expect.any(String) as string,
        domainName: `${F}d2.example`,
        expiresOn: DATE.expiredNineDays,
        daysToExpiry: -9
      }
    })
  })

  it('keeps one client apart from another: its own domain, service, subdomain and links, and nothing of c1', async () => {
    expect(await clientStats(ids['c2'] as string)).toStrictEqual({
      domains: 2,
      subdomains: 1,
      services: 1,
      notes: 0,
      appDatabases: expectedGrid({ 'POSTGRES/PRODUCTION': [1, 1] }),
      yearlyCents: 1724,
      oneOffCents: 0,
      nextExpiry: {
        domainId: expect.any(String) as string,
        domainName: `${F}d12.example`,
        expiresOn: DATE.yesterday,
        daysToExpiry: -1
      }
    })
  })

  it('counts a client with nothing as zeros, every engine and environment, and no next expiry', async () => {
    expect(await clientStats(ids['empty'] as string)).toStrictEqual({
      domains: 0,
      subdomains: 0,
      services: 0,
      notes: 0,
      appDatabases: expectedGrid({}),
      yearlyCents: 0,
      oneOffCents: 0,
      nextExpiry: null
    })
  })

  it('counts the subdomains and services of a LAN website, and neither bills it nor counts it among the domains or expiries', async () => {
    const idClient = await client('lan-only')
    const { id: website } = await db
      .insertInto('domain')
      .values({ name: `${F}intranet.example.lan`, kind: 'lan', idClient, invoiceFrequency: null, paymentTermsDays: null })
      .returning('id')
      .executeTakeFirstOrThrow()

    // The service refuses a price here; written past it, it is still no money.
    await priced(await subdomain(website, 'www'), 'app', 500, 'monthly')

    expect(await clientStats(idClient)).toStrictEqual({
      domains: 0,
      subdomains: 1,
      services: 1,
      notes: 0,
      appDatabases: expectedGrid({}),
      yearlyCents: 0,
      oneOffCents: 0,
      nextExpiry: null
    })
  })

  it('bills an archived client like any other', async () => {
    expect(await clientStats(ids['archived'] as string)).toMatchObject({ domains: 1, yearlyCents: 1200, oneOffCents: 0 })
  })

  it('widens a price before it multiplies it: 2147483647 cents a month is 25769803764 a year, which no integer holds', async () => {
    expect(await clientStats(ids['t1'] as string)).toMatchObject({ yearlyCents: 25_769_803_764, oneOffCents: 0 })
  })

  it('bills a one-off and nothing yearly for a client whose only domain is one', async () => {
    expect(await clientStats(ids['t3'] as string)).toMatchObject({ yearlyCents: 0, oneOffCents: 2_000_000_000 })
  })

  it('answers NOT_FOUND for a client that does not exist, and for text that is no id', async () => {
    for (const id of ['0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000', 'nope']) {
      const answer = await gql(service, authorization, CLIENT_STATS, { id })

      expect(codesOf(answer)).toStrictEqual(['NOT_FOUND'])
    }
  })
})

describe('the distinct links of clientStats', () => {
  it('counts a user reached from two subdomains once, and a database with two users once', async () => {
    const stats = (await clientStats(ids['c1'] as string)) as {
      appDatabases: { engine: string; environment: string | null; databases: number; users: number }[]
    }

    expect(stats.appDatabases.find((entry) => entry.engine === 'POSTGRES' && entry.environment === 'PRODUCTION')).toStrictEqual({
      engine: 'POSTGRES',
      environment: 'PRODUCTION',
      databases: 1,
      users: 2
    })
  })
})

describe('globalStats', () => {
  it('answers every engine and every environment, in the order of the enums, whatever the tables hold', async () => {
    const stats = await globalStats()

    expect(stats.instances.map((entry) => entry.engine)).toStrictEqual([
      'MONGODB',
      'REDIS',
      'POSTGRES',
      'MYSQL',
      'NEO4J',
      'QDRANT'
    ])
    expect(stats.appDatabases.map(({ engine, environment }) => ({ engine, environment }))).toStrictEqual(
      expectedGrid({}).map(({ engine, environment }) => ({ engine, environment }))
    )
  })

  it('counts at least what the scene holds', async () => {
    const stats = await globalStats()
    const instances = Object.fromEntries(stats.instances.map((entry) => [entry.engine, entry]))
    const entry = (engine: string, environment: string | null) =>
      stats.appDatabases.find((found) => found.engine === engine && found.environment === environment)

    expect(stats.clients.active).toBeGreaterThanOrEqual(7)
    expect(stats.clients.archived).toBeGreaterThanOrEqual(1)
    expect(stats.domains).toBeGreaterThanOrEqual(12)
    expect(stats.subdomains).toBeGreaterThanOrEqual(4)
    expect(stats.services).toBeGreaterThanOrEqual(6)
    expect(stats.datacenters).toBeGreaterThanOrEqual(2)
    expect(instances['POSTGRES']?.instances).toBeGreaterThanOrEqual(3)
    expect(instances['POSTGRES']?.nodes).toBeGreaterThanOrEqual(3)
    expect(instances['REDIS']?.instances).toBeGreaterThanOrEqual(1)
    expect(entry('POSTGRES', 'PRODUCTION')?.databases).toBeGreaterThanOrEqual(2)
    expect(entry('POSTGRES', 'PRODUCTION')?.users).toBeGreaterThanOrEqual(3)
    expect(entry('POSTGRES', null)?.databases).toBeGreaterThanOrEqual(1)
    expect(entry('REDIS', 'DEVELOPMENT')?.users).toBeGreaterThanOrEqual(1)
    expect(stats.revenue.yearlyCents).toBeGreaterThanOrEqual(29_769_826_538)
    expect(stats.revenue.oneOffCents).toBeGreaterThanOrEqual(2_000_001_100)
  })

  it('counts the expiry windows from the service clock, today and the last day of each window included, exactly', async () => {
    expect([TODAY, utcDateAfter(NOW, 30), utcDateAfter(NOW, 60), utcDateAfter(NOW, 90)]).toStrictEqual([
      DATE.today,
      DATE.d30,
      DATE.d60,
      DATE.d90
    ])
    const after = (await globalStats()).expiry
    const added = {
      expired: after.expired - expiryBefore.expired,
      within30Days: after.within30Days - expiryBefore.within30Days,
      within60Days: after.within60Days - expiryBefore.within60Days,
      within90Days: after.within90Days - expiryBefore.within90Days
    }

    // two expired (nine days ago, yesterday); two in the first 30 days (today, the 30th); 31 and 60 add two; the 90th adds one; the 91st none
    expect(added).toStrictEqual({ expired: 2, within30Days: 2, within60Days: 4, within90Days: 5 })
  })

  it('counts the passwords unchanged for more than a year, by purpose: exactly a year is not more, and no later update counts', async () => {
    const after = (await globalStats()).staleCredentials
    const added = after.byPurpose.map(({ purpose, count }) => ({
      purpose,
      count: count - (staleBefore.byPurpose.find((entry) => entry.purpose === purpose)?.count ?? 0)
    }))

    // every secret above was written just now, so its `updated_at` is today's: only `value_changed_at` makes any of them old
    expect(after.total - staleBefore.total).toBe(3)
    expect(added).toStrictEqual(expectedByPurpose(1, 2))
  })

  it('lists every registrar with what its domains bill, the ones with none at 0, most yearly revenue first, then by name', async () => {
    const mine = (await globalStats()).revenue.byRegistrar.filter((entry) => entry.name.startsWith(F))

    expect(mine).toStrictEqual([
      { id: ids['r5'], name: `${F}r5`, domains: 4, yearlyCents: 29_769_803_764, oneOffCents: 2_000_000_000 },
      { id: ids['r1'], name: `${F}r1`, domains: 2, yearlyCents: 17_000, oneOffCents: 0 },
      { id: ids['r2'], name: `${F}r2`, domains: 6, yearlyCents: 3600, oneOffCents: 700 },
      { id: ids['rza'], name: `${F}r-za`, domains: 0, yearlyCents: 0, oneOffCents: 0 },
      { id: ids['rzb'], name: `${F}r-zb`, domains: 0, yearlyCents: 0, oneOffCents: 0 }
    ])
  })

  it('ranks the clients by yearly revenue, a tie by id, and leaves out the ones that bill nothing a year', async () => {
    const top = (await globalStats()).revenue.topClients

    expect(top.slice(0, 3)).toStrictEqual([
      { id: ids['t1'], legalName: `${F}t1`, yearlyCents: 25_769_803_764, oneOffCents: 0 },
      { id: ids['t2a'], legalName: `${F}t2a`, yearlyCents: 2_000_000_000, oneOffCents: 0 },
      { id: ids['t2b'], legalName: `${F}t2b`, yearlyCents: 2_000_000_000, oneOffCents: 0 }
    ])
    expect(top.length).toBeLessThanOrEqual(10)
    expect(top.map((entry) => entry.yearlyCents)).toStrictEqual([...top.map((entry) => entry.yearlyCents)].sort((a, b) => b - a))
    expect(top.every((entry) => entry.yearlyCents > 0)).toBe(true)
    expect(top.map((entry) => entry.id)).not.toContain(ids['t3'])
    expect(top.map((entry) => entry.id)).not.toContain(ids['empty'])
  })

  it('agrees, statement by statement, with an independent count of the same snapshot of the tables', async () => {
    await db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        const snapshot = await reference.readSnapshot(trx)
        const counts = await readOne(trx, globalCounts())
        const total = await readOne(trx, revenueTotal())
        const registrars = await readAll(trx, registrarRevenue())
        const top = await readAll(trx, topClientRevenue())
        const [in30, in60, in90] = [utcDateAfter(NOW, 30), utcDateAfter(NOW, 60), utcDateAfter(NOW, 90)]
        const windows = await readOne(trx, expiryCounts(TODAY, in30, in60, in90))
        const cutoff = utcYearBefore(NOW)

        expect(staleCredentialCounts(await readAll(trx, staleSecrets(cutoff))).byPurpose).toStrictEqual(
          reference.staleSecrets(snapshot, new Date(cutoff))
        )

        expect(Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, Number(value)]))).toStrictEqual(
          reference.counts(snapshot)
        )
        expect(engineCounts(await readAll(trx, engineInstances()))).toStrictEqual(reference.instancesPerEngine(snapshot))
        expect(appDatabaseCounts(await readAll(trx, appDatabaseGrid()))).toStrictEqual(reference.appDatabaseGrid(snapshot))
        expect({
          expired: Number(windows.expired),
          within30Days: Number(windows.within30Days),
          within60Days: Number(windows.within60Days),
          within90Days: Number(windows.within90Days)
        }).toStrictEqual(reference.expiry(snapshot, TODAY, in30, in60, in90))
        expect({ yearlyCents: Number(total.yearlyCents), oneOffCents: Number(total.oneOffCents) }).toStrictEqual(
          reference.totalRevenue(snapshot)
        )
        const byId = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => (a.id < b.id ? -1 : 1))

        expect(
          byId(
            registrars.map((row) => ({
              id: row.id,
              name: row.name,
              domains: Number(row.domains),
              yearlyCents: Number(row.yearlyCents),
              oneOffCents: Number(row.oneOffCents)
            }))
          )
        ).toStrictEqual(byId(reference.registrarRevenue(snapshot)))
        expect(registrars.map((row) => Number(row.yearlyCents))).toStrictEqual(
          registrars.map((row) => Number(row.yearlyCents)).sort((a, b) => b - a)
        )
        expect(
          top.map((row) => ({
            id: row.id,
            legalName: row.legalName,
            yearlyCents: Number(row.yearlyCents),
            oneOffCents: Number(row.oneOffCents)
          }))
        ).toStrictEqual(reference.topClients(snapshot))
      })
  })
})

describe('engineStats', () => {
  async function engineStats(engine: string) {
    const answer = await gql(service, authorization, ENGINE_STATS, { engine })

    expect(answer.errors).toBeUndefined()

    return answer.data?.['engineStats'] as {
      engine: string
      instances: number
      nodes: number
      datacenters: number
      accounts: number
      clients: number
      versions: { version: string | null; instances: number }[]
      appDatabases: { engine: string; environment: string | null; databases: number; users: number }[]
    }
  }

  it('lists the versions in use with their instances, the most used first', async () => {
    const versions = (await engineStats('POSTGRES')).versions.filter((entry) => entry.version?.startsWith(F) === true)

    expect(versions).toStrictEqual([
      { version: V1, instances: 2 },
      { version: V2, instances: 1 }
    ])
    expect((await engineStats('REDIS')).versions.filter((entry) => entry.version?.startsWith(F) === true)).toStrictEqual([
      { version: V3, instances: 1 }
    ])
  })

  it('counts at least what the scene runs on PostgreSQL, and one entry for each environment (and shared)', async () => {
    const stats = await engineStats('POSTGRES')

    expect(stats.engine).toBe('POSTGRES')
    expect(stats.instances).toBeGreaterThanOrEqual(3)
    expect(stats.nodes).toBeGreaterThanOrEqual(3)
    expect(stats.datacenters).toBeGreaterThanOrEqual(2)
    expect(stats.accounts).toBeGreaterThanOrEqual(2)
    expect(stats.clients).toBeGreaterThanOrEqual(2)
    expect(stats.appDatabases.map(({ engine, environment }) => ({ engine, environment }))).toStrictEqual(
      expectedGrid({}, ['POSTGRES']).map(({ engine, environment }) => ({ engine, environment }))
    )
    expect(stats.appDatabases.find((entry) => entry.environment === 'PRODUCTION')?.databases).toBeGreaterThanOrEqual(2)
  })

  it('answers every engine, and an unknown one is refused by the schema', async () => {
    for (const engine of ['MONGODB', 'REDIS', 'POSTGRES', 'MYSQL', 'NEO4J', 'QDRANT']) {
      expect((await engineStats(engine)).engine).toBe(engine)
    }

    const response = await fetch(`${service.url}/admin-authenticated-resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization },
      body: JSON.stringify({ query: '{ engineStats(engine: ORACLE) { instances } }' })
    })

    expect(response.status).toBe(400)
  })

  it.each(['mongodb', 'redis', 'postgres', 'mysql', 'neo4j', 'qdrant'] as DbEngine[])(
    'agrees, statement by statement, with an independent count of the same snapshot, for %s',
    async (engine) => {
      await db
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (trx) => {
          const snapshot = await reference.readSnapshot(trx)
          const figures = await readOne(trx, engineFigures(engine))
          const versions = await readAll(trx, engineVersions(engine))

          expect(Object.fromEntries(Object.entries(figures).map(([key, value]) => [key, Number(value)]))).toStrictEqual(
            reference.engineFigures(snapshot, engine)
          )
          expect(new Map(versions.map((row) => [row.version, Number(row.instances)]))).toStrictEqual(
            reference.engineVersions(snapshot, engine)
          )
          expect(versions.map((row) => Number(row.instances))).toStrictEqual(
            versions.map((row) => Number(row.instances)).sort((a, b) => b - a)
          )
          expect(appDatabaseCounts(await readAll(trx, engineAppDatabases(engine)))).toStrictEqual(
            reference.appDatabaseGrid(snapshot, [engine])
          )
        })
    }
  )
})
