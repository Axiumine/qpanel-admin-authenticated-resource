import { afterEach, describe, expect, it } from 'vitest'

import { startTestApp, type TestApp } from '../support/app.mts'
import { TOKEN } from '../support/session.mts'
import {
  CLIENT_ID,
  CLIENT_STATEMENTS,
  ENGINE_STATEMENTS,
  engineRows,
  expectedByPurpose,
  expectedGrid,
  flat,
  GLOBAL_STATEMENTS,
  gridRows,
  secretRows
} from '../support/stats.mts'
import { errorCodes } from '../support/vault.mts'

/**
 * The statistics read over the real Koa and Apollo stack and a fake PostgreSQL: the SQL each figure group sends, as text and as
 * parameters, what each row becomes, and that nothing is ever written. What the SQL means, the zero entries of the grids included,
 * is the integration test's: a fake answers whatever it is scripted to.
 */
let running: TestApp | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
})

type Rows = Record<string, unknown>[]

async function start(rows: (text: string) => Rows = () => []): Promise<TestApp> {
  running = await startTestApp({ db: { rows: (sql) => rows(flat(sql)) } })

  return running
}

/** Every statement that reached PostgreSQL, whitespace collapsed, with its parameters: a map, so the order does not matter. */
function sent(app: TestApp): Record<string, readonly unknown[]> {
  return Object.fromEntries(app.fakeDb.queries.map((query) => [flat(query.sql), query.parameters]))
}

const OPERATIONS: [string, string][] = [
  ['globalStats', '{ globalStats { domains } }'],
  ['clientStats', `{ clientStats(id: "${CLIENT_ID}") { domains } }`],
  ['engineStats', '{ engineStats(engine: POSTGRES) { instances } }']
]

describe('every operation of the statistics module', () => {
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
    const app = await start(aggregates)

    expect((await app.post({ query })).status).toBe(200)
  })

  it.each(OPERATIONS)('%s writes nothing: every statement is a select, and no transaction is opened', async (_name, query) => {
    const app = await start(aggregates)

    await app.post({ query })

    expect(app.fakeDb.statements.length).toBeGreaterThan(0)
    expect(app.fakeDb.statements.every((sql) => /^(select|with) /u.test(flat(sql)))).toBe(true)
    expect(app.fakeDb.transactions).toStrictEqual([])
  })

  it.each(OPERATIONS)('%s answers a generic 500 when PostgreSQL fails, quoting nothing', async (_name, query) => {
    running = await startTestApp({ dbFails: true })

    const response = await running.post({ query })

    expect(errorCodes(response)).toStrictEqual(['INTERNAL_SERVER_ERROR'])
    expect(response.text).not.toMatch(/postgres is down|qpanel\./u)
  })
})

/** What PostgreSQL answers an aggregate with no `GROUP BY`, over empty tables: one row of zeros. */
const ZERO_COUNTS = {
  active_clients: '0',
  archived_clients: '0',
  domains: '0',
  subdomains: '0',
  services: '0',
  datacenters: '0'
}
const ZERO_EXPIRY = { expired: '0', within_30_days: '0', within_60_days: '0', within_90_days: '0' }
const ZERO_MONEY = { yearly_cents: '0', one_off_cents: '0' }

/** An empty agency: the single-row statements answer their zeros, every other statement no row. */
function aggregates(text: string): Rows {
  if (text.includes('as active_clients')) return [ZERO_COUNTS]
  if (text.includes('as within_30_days')) return [ZERO_EXPIRY]
  if (text.includes('as notes')) return [{ domains: '0', subdomains: '0', services: '0', notes: '0' }]
  if (text.includes('as clients')) return [{ instances: '0', nodes: '0', datacenters: '0', accounts: '0', clients: '0' }]
  if (text.includes('as yearly_cents') && !text.includes('group by')) return [ZERO_MONEY]

  return []
}

interface GlobalScene {
  readonly counts?: Rows
  readonly instances?: Rows
  readonly appDatabases?: Rows
  readonly expiry?: Rows
  readonly total?: Rows
  readonly registrars?: Rows
  readonly topClients?: Rows
  readonly secrets?: Rows
}

/** The dashboard's statements, told apart by the text each is the only one to have. */
function dashboard(scene: GlobalScene = {}) {
  return (text: string): Rows => {
    if (text.includes('as active_clients')) return scene.counts ?? [ZERO_COUNTS]
    if (text.includes('as within_30_days')) return scene.expiry ?? [ZERO_EXPIRY]
    if (text.includes('as secrets')) return scene.secrets ?? secretRows()
    if (text.endsWith('limit $1')) return scene.topClients ?? []
    if (text.includes('from qpanel.registrar r')) return scene.registrars ?? []
    if (text.startsWith('with billing')) return scene.total ?? [ZERO_MONEY]
    if (text.includes('as nodes')) return scene.instances ?? engineRows()

    return scene.appDatabases ?? gridRows()
  }
}

const GLOBAL_QUERY = `{ globalStats {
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

describe('globalStats', () => {
  it('answers every figure of the dashboard, the text a count comes back as turned into a number', async () => {
    const app = await start(
      dashboard({
        counts: [
          { active_clients: '12', archived_clients: '3', domains: '40', subdomains: '55', services: '61', datacenters: '4' }
        ],
        instances: engineRows({ POSTGRES: [2, 5], MONGODB: [1, 3] }),
        appDatabases: gridRows({
          'POSTGRES/PRODUCTION': [2, 5],
          'POSTGRES/SHARED': [1, 1],
          'REDIS/DEVELOPMENT': [3, 0],
          'MYSQL/TESTING': [7, 9]
        }),
        expiry: [{ expired: '2', within_30_days: '3', within_60_days: '5', within_90_days: '8' }],
        total: [{ yearly_cents: '1234567890123', one_off_cents: '45000' }],
        registrars: [
          { id: 'r-1', name: 'Aruba', domains: '30', yearly_cents: '900000', one_off_cents: '1000' },
          { id: 'r-2', name: 'Gandi', domains: '0', yearly_cents: '0', one_off_cents: '0' }
        ],
        topClients: [
          { id: 'c-1', legal_name: 'Acme Srl', yearly_cents: '700000', one_off_cents: '2500' },
          { id: 'c-2', legal_name: 'Beta SpA', yearly_cents: '1200', one_off_cents: '0' }
        ],
        secrets: secretRows(3, 4)
      })
    )
    const response = await app.post({ query: GLOBAL_QUERY })

    expect(response.json()).toStrictEqual({
      data: {
        globalStats: {
          clients: { active: 12, archived: 3 },
          domains: 40,
          subdomains: 55,
          services: 61,
          datacenters: 4,
          instances: [
            { engine: 'MONGODB', instances: 1, nodes: 3 },
            { engine: 'REDIS', instances: 0, nodes: 0 },
            { engine: 'POSTGRES', instances: 2, nodes: 5 },
            { engine: 'MYSQL', instances: 0, nodes: 0 },
            { engine: 'NEO4J', instances: 0, nodes: 0 },
            { engine: 'QDRANT', instances: 0, nodes: 0 }
          ],
          appDatabases: expectedGrid({
            'POSTGRES/PRODUCTION': [2, 5],
            'POSTGRES/SHARED': [1, 1],
            'REDIS/DEVELOPMENT': [3, 0],
            'MYSQL/TESTING': [7, 9]
          }),
          expiry: { expired: 2, within30Days: 3, within60Days: 5, within90Days: 8 },
          revenue: {
            yearlyCents: 1234567890123,
            oneOffCents: 45000,
            byRegistrar: [
              { id: 'r-1', name: 'Aruba', domains: 30, yearlyCents: 900000, oneOffCents: 1000 },
              { id: 'r-2', name: 'Gandi', domains: 0, yearlyCents: 0, oneOffCents: 0 }
            ],
            topClients: [
              { id: 'c-1', legalName: 'Acme Srl', yearlyCents: 700000, oneOffCents: 2500 },
              { id: 'c-2', legalName: 'Beta SpA', yearlyCents: 1200, oneOffCents: 0 }
            ]
          },
          staleCredentials: {
            total: 7,
            byPurpose: expectedByPurpose(3, 4)
          }
        }
      }
    })
  })

  it('answers the zeros of an empty agency: every entry PostgreSQL answers is there, and the lists are empty', async () => {
    const app = await start(dashboard())
    const response = await app.post({ query: GLOBAL_QUERY })

    expect(response.json()).toStrictEqual({
      data: {
        globalStats: {
          clients: { active: 0, archived: 0 },
          domains: 0,
          subdomains: 0,
          services: 0,
          datacenters: 0,
          instances: [
            { engine: 'MONGODB', instances: 0, nodes: 0 },
            { engine: 'REDIS', instances: 0, nodes: 0 },
            { engine: 'POSTGRES', instances: 0, nodes: 0 },
            { engine: 'MYSQL', instances: 0, nodes: 0 },
            { engine: 'NEO4J', instances: 0, nodes: 0 },
            { engine: 'QDRANT', instances: 0, nodes: 0 }
          ],
          appDatabases: expectedGrid({}),
          expiry: { expired: 0, within30Days: 0, within60Days: 0, within90Days: 0 },
          revenue: { yearlyCents: 0, oneOffCents: 0, byRegistrar: [], topClients: [] },
          staleCredentials: {
            total: 0,
            byPurpose: expectedByPurpose()
          }
        }
      }
    })
    expect(expectedGrid({})).toHaveLength(20)
  })

  it('sends one statement per figure group, eight in all, as these texts and with these parameters', async () => {
    const app = await start(dashboard())

    await app.post({ query: GLOBAL_QUERY })

    expect(sent(app)).toStrictEqual(GLOBAL_STATEMENTS)
    expect(app.fakeDb.queries).toHaveLength(8)
  })

  it('counts the expiry windows from the UTC date of the injected clock: 2026-11-27 and the days 30, 60 and 90 after it', async () => {
    const app = await start(dashboard())

    await app.post({ query: '{ globalStats { expiry { expired } } }' })

    const expiry = app.fakeDb.queries.find((query) => flat(query.sql).includes('within_30_days'))

    expect(expiry?.parameters).toStrictEqual([
      '2026-11-27',
      '2026-11-27',
      '2026-12-27',
      '2026-11-27',
      '2027-01-26',
      '2026-11-27',
      '2027-02-25'
    ])
  })

  it('keeps every list in the order PostgreSQL answered, without sorting it or filling it in again', async () => {
    const app = await start(
      dashboard({
        instances: [
          { engine: 'mysql', instances: '1', nodes: '2' },
          { engine: 'redis', instances: '3', nodes: '4' }
        ],
        appDatabases: [
          { engine: 'mysql', environment: null, databases: '1', users: '2' },
          { engine: 'redis', environment: 'testing', databases: '3', users: '4' }
        ],
        topClients: [
          { id: 'c-9', legal_name: 'Zeta', yearly_cents: '5', one_off_cents: '0' },
          { id: 'c-1', legal_name: 'Alfa', yearly_cents: '5', one_off_cents: '0' }
        ],
        registrars: [
          { id: 'r-9', name: 'Zeta', domains: '1', yearly_cents: '5', one_off_cents: '0' },
          { id: 'r-1', name: 'Alfa', domains: '1', yearly_cents: '5', one_off_cents: '0' }
        ]
      })
    )
    const response = await app.post({
      query:
        '{ globalStats { instances { engine } appDatabases { engine environment } revenue { byRegistrar { id } topClients { id } } } }'
    })

    expect(response.json()).toStrictEqual({
      data: {
        globalStats: {
          instances: [{ engine: 'MYSQL' }, { engine: 'REDIS' }],
          appDatabases: [
            { engine: 'MYSQL', environment: null },
            { engine: 'REDIS', environment: 'TESTING' }
          ],
          revenue: { byRegistrar: [{ id: 'r-9' }, { id: 'r-1' }], topClients: [{ id: 'c-9' }, { id: 'c-1' }] }
        }
      }
    })
  })
})

const CLIENT_QUERY = `{ clientStats(id: "${CLIENT_ID}") {
  domains subdomains services notes
  appDatabases { engine environment databases users }
  yearlyCents oneOffCents
  nextExpiry { domainId domainName expiresOn daysToExpiry }
} }`

interface ClientScene {
  readonly counts?: Rows
  readonly revenue?: Rows
  readonly appDatabases?: Rows
  readonly next?: Rows
}

/** `clientStats`'s statements: the client's counts, its revenue, its databases through the links, its next expiry. */
function client(scene: ClientScene = {}) {
  return (text: string): Rows => {
    if (text.includes('as notes')) return scene.counts ?? [{ domains: '0', subdomains: '0', services: '0', notes: '0' }]
    if (text.includes('from billing b')) return scene.revenue ?? [ZERO_MONEY]
    if (text.includes('subdomain_app_database')) return scene.appDatabases ?? gridRows()

    return scene.next ?? []
  }
}

describe('clientStats', () => {
  it('answers the counts, the revenue, the databases and the next expiry of the client', async () => {
    const app = await start(
      client({
        counts: [{ domains: '4', subdomains: '9', services: '11', notes: '2' }],
        revenue: [{ yearly_cents: '123400', one_off_cents: '5600' }],
        appDatabases: gridRows({ 'MONGODB/STAGING': [2, 3], 'POSTGRES/SHARED': [1, 1] }),
        next: [{ id: 'd-1', name: 'acme.example', expires_on: '2026-12-01' }]
      })
    )
    const response = await app.post({ query: CLIENT_QUERY })

    expect(response.json()).toStrictEqual({
      data: {
        clientStats: {
          domains: 4,
          subdomains: 9,
          services: 11,
          notes: 2,
          appDatabases: expectedGrid({ 'MONGODB/STAGING': [2, 3], 'POSTGRES/SHARED': [1, 1] }),
          yearlyCents: 123400,
          oneOffCents: 5600,
          nextExpiry: { domainId: 'd-1', domainName: 'acme.example', expiresOn: '2026-12-01', daysToExpiry: 4 }
        }
      }
    })
  })

  it('answers a domain that has already expired as the next expiry, with a negative number of days', async () => {
    const app = await start(client({ next: [{ id: 'd-2', name: 'late.example', expires_on: '2026-11-20' }] }))
    const response = await app.post({
      query: '{ clientStats(id: "' + CLIENT_ID + '") { nextExpiry { expiresOn daysToExpiry } } }'
    })

    expect(response.json()).toStrictEqual({
      data: { clientStats: { nextExpiry: { expiresOn: '2026-11-20', daysToExpiry: -7 } } }
    })
  })

  it('answers a domain that expires today with 0 days', async () => {
    const app = await start(client({ next: [{ id: 'd-3', name: 'today.example', expires_on: '2026-11-27' }] }))
    const response = await app.post({ query: '{ clientStats(id: "' + CLIENT_ID + '") { nextExpiry { daysToExpiry } } }' })

    expect(response.json()).toStrictEqual({ data: { clientStats: { nextExpiry: { daysToExpiry: 0 } } } })
  })

  it('answers the zeros PostgreSQL answers and no next expiry for a client with nothing', async () => {
    const app = await start(client())
    const response = await app.post({ query: CLIENT_QUERY })

    expect(response.json()).toStrictEqual({
      data: {
        clientStats: {
          domains: 0,
          subdomains: 0,
          services: 0,
          notes: 0,
          appDatabases: expectedGrid({}),
          yearlyCents: 0,
          oneOffCents: 0,
          nextExpiry: null
        }
      }
    })
  })

  it('sends four statements, as these texts, each with the id of the client as a parameter', async () => {
    const app = await start(client())

    await app.post({ query: CLIENT_QUERY })

    expect(sent(app)).toStrictEqual(CLIENT_STATEMENTS)
    expect(app.fakeDb.queries).toHaveLength(4)
  })

  it('answers NOT_FOUND for a client that does not exist: the counts statement answers no row', async () => {
    const app = await start(client({ counts: [] }))
    const response = await app.post({ query: CLIENT_QUERY })

    expect(errorCodes(response)).toStrictEqual(['NOT_FOUND'])
    expect(response.text).not.toContain(CLIENT_ID)
  })

  it.each([
    ['text that is no id', 'nope'],
    ['an id with braces', `{${CLIENT_ID}}`],
    ['an empty id', '']
  ])('answers NOT_FOUND for %s, with no statement', async (_label, id) => {
    const app = await start(client())
    const response = await app.post({ query: '{ clientStats(id: "' + id + '") { domains } }' })

    expect(errorCodes(response)).toStrictEqual(['NOT_FOUND'])
    expect(app.fakeDb.statements).toStrictEqual([])
  })
})

const ENGINE_QUERY = `{ engineStats(engine: POSTGRES) {
  engine instances nodes datacenters accounts clients
  versions { version instances }
  appDatabases { engine environment databases users }
} }`

interface EngineScene {
  readonly counts?: Rows
  readonly versions?: Rows
  readonly appDatabases?: Rows
}

function engine(scene: EngineScene = {}) {
  return (text: string): Rows => {
    if (text.includes('as clients')) {
      return scene.counts ?? [{ instances: '0', nodes: '0', datacenters: '0', accounts: '0', clients: '0' }]
    }

    if (text.includes('group by version')) return scene.versions ?? []

    return scene.appDatabases ?? gridRows({}, ['POSTGRES'])
  }
}

describe('engineStats', () => {
  it('answers the figures of the engine, with the versions in use and the databases of each environment', async () => {
    const app = await start(
      engine({
        counts: [{ instances: '3', nodes: '7', datacenters: '2', accounts: '5', clients: '4' }],
        versions: [
          { version: '18.7', instances: '2' },
          { version: null, instances: '1' }
        ],
        appDatabases: gridRows({ 'POSTGRES/PRODUCTION': [6, 8], 'POSTGRES/SHARED': [1, 0] }, ['POSTGRES'])
      })
    )
    const response = await app.post({ query: ENGINE_QUERY })

    expect(response.json()).toStrictEqual({
      data: {
        engineStats: {
          engine: 'POSTGRES',
          instances: 3,
          nodes: 7,
          datacenters: 2,
          accounts: 5,
          clients: 4,
          versions: [
            { version: '18.7', instances: 2 },
            { version: null, instances: 1 }
          ],
          appDatabases: expectedGrid({ 'POSTGRES/PRODUCTION': [6, 8], 'POSTGRES/SHARED': [1, 0] }, ['POSTGRES'])
        }
      }
    })
  })

  it('answers the zeros of an engine nothing runs on: no version, and the entry of each environment (and shared)', async () => {
    const app = await start(engine())
    const response = await app.post({ query: ENGINE_QUERY })

    expect(response.json()).toStrictEqual({
      data: {
        engineStats: {
          engine: 'POSTGRES',
          instances: 0,
          nodes: 0,
          datacenters: 0,
          accounts: 0,
          clients: 0,
          versions: [],
          appDatabases: expectedGrid({}, ['POSTGRES'])
        }
      }
    })
    expect(expectedGrid({}, ['POSTGRES'])).toHaveLength(5)
  })

  it('sends three statements, as these texts, each with the stored name of the engine as its parameter', async () => {
    const app = await start(engine())

    await app.post({ query: ENGINE_QUERY })

    expect(sent(app)).toStrictEqual(ENGINE_STATEMENTS)
    expect(app.fakeDb.queries).toHaveLength(3)
  })

  it.each([
    ['MONGODB', 'mongodb'],
    ['REDIS', 'redis'],
    ['POSTGRES', 'postgres'],
    ['MYSQL', 'mysql'],
    ['NEO4J', 'neo4j'],
    ['QDRANT', 'qdrant']
  ])('maps the engine %s to %s, in the answer and in the parameters', async (name, stored) => {
    const app = await start(engine({ appDatabases: gridRows({}, [name]) }))
    const response = await app.post({ query: `{ engineStats(engine: ${name}) { engine appDatabases { engine } } }` })

    expect(
      (response.json() as { data: { engineStats: { engine: string; appDatabases: { engine: string }[] } } }).data.engineStats
    ).toStrictEqual({
      engine: name,
      appDatabases: expectedGrid({}, [name]).map(({ engine: found }) => ({ engine: found }))
    })
    expect(app.fakeDb.queries.every((query) => query.parameters.every((parameter) => parameter === stored))).toBe(true)
  })

  it('refuses an engine the schema does not have, with no statement', async () => {
    const app = await start(engine())
    const response = await app.post({ query: '{ engineStats(engine: ORACLE) { instances } }' })

    expect(response.status).toBe(400)
    expect(app.fakeDb.statements).toStrictEqual([])
  })
})
