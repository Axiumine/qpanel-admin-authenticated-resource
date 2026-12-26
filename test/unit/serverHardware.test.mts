import { afterEach, describe, expect, it } from 'vitest'

import { readDisks, readHardware, SERVER_DISKS_MAX } from '../../src/modules/server/hardware.mts'
import { startTestApp, type TestApp } from '../support/app.mts'

/**
 * The hardware, the price and the ISO image of a server: what is read of them, and over the real stack and a fake PostgreSQL
 * the statements of the two writes and of the two fields that are asked apart.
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
const DATACENTER_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0009'
const ISO_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0005'
const AT = new Date('2026-12-23T10:00:00.000Z')

const ROW = {
  id: ID,
  id_datacenter: DATACENTER_ID,
  name: 'web1',
  notes: null,
  cpu_count: 8,
  ram_gb: 32,
  monthly_price_cents: 4950,
  monthly_price_currency: 'usd',
  renewal_months: 12,
  renewal_date: '2026-01-31',
  id_iso_image: ISO_ID,
  created_at: AT,
  updated_at: AT,
  datacenter_name: 'FSN1'
}
const ISO_ROW = { id: ISO_ID, name: 'Debian', image_mime: null, image_bytes: null, created_at: AT, updated_at: AT }
const DISK_ROWS = [
  { size_gb: 512, technology: 'nvme' },
  { size_gb: 4000, technology: 'hdd' }
]

const HARDWARE =
  'cpuCount ramGb monthlyPriceCents monthlyPriceCurrency renewalMonths renewalDate disks { sizeGb technology } isoImage { id name }'
const INPUT = {
  cpuCount: 8,
  ramGb: 32,
  monthlyPriceCents: 4950,
  monthlyPriceCurrency: 'USD',
  renewalMonths: 12,
  renewalDate: '2026-01-31',
  idIsoImage: ISO_ID,
  disks: [
    { sizeGb: 512, technology: 'NVME' },
    { sizeGb: 4000, technology: 'HDD' }
  ]
}

const answering = (sql: string): Record<string, unknown>[] => {
  if (sql.startsWith('select "size_gb"')) return DISK_ROWS
  if (sql.includes('from "qpanel"."iso_image"')) return [ISO_ROW]
  if (sql.startsWith('select "name" from "qpanel"."datacenter"')) return [{ name: 'FSN1' }]

  return [ROW]
}

const CREATE = `mutation ($input: ServerInput!) { createServer(input: $input) { id } }`
const UPDATE = `mutation ($input: ServerUpdateInput!) { updateServer(id: "${ID}", input: $input) { id } }`
const BAD = { errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] }

const ISO_CHECK = { sql: 'select "id" from "qpanel"."iso_image" where "id" = $1', parameters: [ISO_ID] }
const INSERT_DISKS = {
  sql: 'insert into "qpanel"."server_disk" ("size_gb", "technology", "id_server", "position") values ($1, $2, $3, $4), ($5, $6, $7, $8)',
  parameters: [512, 'nvme', ID, 0, 4000, 'hdd', ID, 1]
}
const DELETE_DISKS = { sql: 'delete from "qpanel"."server_disk" where "id_server" = $1', parameters: [ID] }

describe('readHardware', () => {
  it('names only what the input names, and clears with a null', () => {
    expect(readHardware({})).toEqual({})

    const cleared = {
      cpuCount: null,
      ramGb: null,
      monthlyPriceCents: null,
      renewalMonths: null,
      renewalDate: null,
      idIsoImage: null
    }

    expect(readHardware(cleared)).toEqual(cleared)
    expect(readHardware({ cpuCount: 1, ramGb: 1, monthlyPriceCents: 0, renewalMonths: 1, idIsoImage: ISO_ID })).toEqual({
      cpuCount: 1,
      ramGb: 1,
      monthlyPriceCents: 0,
      renewalMonths: 1,
      idIsoImage: ISO_ID
    })
  })

  it('takes the currency of the price, a null as euro', () => {
    expect(readHardware({ monthlyPriceCurrency: 'chf' })).toEqual({ monthlyPriceCurrency: 'chf' })
    expect(readHardware({ monthlyPriceCurrency: null })).toEqual({ monthlyPriceCurrency: 'eur' })
  })

  it.each([1, 2, 4, 6, 12, 24, 36, 48])('takes a renewal of %i months', (renewalMonths) => {
    expect(readHardware({ renewalMonths })).toEqual({ renewalMonths })
  })

  it.each([
    { cpuCount: 0 },
    { ramGb: 0 },
    { monthlyPriceCents: -1 },
    { renewalMonths: 0 },
    { renewalMonths: 3 },
    { renewalMonths: 60 },
    { idIsoImage: 'nope' }
  ])('refuses %o', (input) => {
    expect(() => readHardware(input)).toThrow()
  })

  it.each([0, 3, 60])('calls a renewal of %i months bad input', (renewalMonths) => {
    expect(() => readHardware({ renewalMonths })).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
  })
})

describe('the day a server renews', () => {
  it('is a calendar date that exists', () => {
    expect(readHardware({ renewalDate: '2028-02-29' })).toEqual({ renewalDate: '2028-02-29' })
  })

  it.each(['', '2027-02-29', '2027-13-01', '31/01/2027', '2027-01-31T00:00:00Z'])('refuses %o as bad input', (renewalDate) => {
    expect(() => readHardware({ renewalDate })).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
  })

  const next = async (row: Record<string, unknown>) => {
    const app = await start({ db: { rows: () => [{ ...ROW, ...row }] } })

    return (await app.post({ query: `{ server(id: "${ID}") { nextRenewalOn } }` })).json()
  }

  // The clock of the test app stands at 27 November 2026.
  it('gives the next renewal from today, once the day and the period are both known', async () => {
    expect(await next({ renewal_date: '2026-01-31', renewal_months: 1 })).toEqual({
      data: { server: { nextRenewalOn: '2026-11-30' } }
    })
  })

  it.each([{ renewal_date: null }, { renewal_months: null }])('gives none with %o', async (row) => {
    expect(await next(row)).toEqual({ data: { server: { nextRenewalOn: null } } })
  })
})

describe('readDisks', () => {
  const disk = { sizeGb: 1, technology: 'sata' } as const

  it('reads the list in its order, a null as no disk', () => {
    expect(readDisks(null)).toEqual([])
    expect(readDisks([disk, { sizeGb: 2, technology: 'hdd' }])).toEqual([disk, { sizeGb: 2, technology: 'hdd' }])
    expect(SERVER_DISKS_MAX).toBe(64)
    expect(readDisks(Array.from({ length: 64 }, () => disk))).toHaveLength(64)
  })

  it('refuses a 65th disk and an empty one', () => {
    expect(() => readDisks(Array.from({ length: 65 }, () => disk))).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
    expect(() => readDisks([{ sizeGb: 0, technology: 'hdd' }])).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
  })
})

describe('Server.disks and Server.isoImage', () => {
  const query = `{ server(id: "${ID}") { ${HARDWARE} } }`

  it('reads them after the server', async () => {
    const app = await start({ db: { rows: answering } })

    expect((await app.post({ query })).json()).toEqual({
      data: {
        server: {
          cpuCount: 8,
          ramGb: 32,
          monthlyPriceCents: 4950,
          monthlyPriceCurrency: 'USD',
          renewalMonths: 12,
          renewalDate: '2026-01-31',
          disks: INPUT.disks,
          isoImage: { id: ISO_ID, name: 'Debian' }
        }
      }
    })
    expect(app.fakeDb.queries.slice(1)).toEqual(
      expect.arrayContaining([
        {
          sql: 'select "size_gb", "technology" from "qpanel"."server_disk" where "id_server" = $1 order by "position"',
          parameters: [ID]
        },
        { sql: 'select * from "qpanel"."iso_image" where "id" = $1', parameters: [ISO_ID] }
      ])
    )
  })

  it('asks for no image when the server names none, and answers none for one deleted meanwhile', async () => {
    const app = await start({ db: { rows: () => [{ ...ROW, id_iso_image: null }] } })

    expect((await app.post({ query: `{ server(id: "${ID}") { isoImage { id } } }` })).json()).toEqual({
      data: { server: { isoImage: null } }
    })
    expect(app.fakeDb.statements).toHaveLength(1)
    await app.stop()

    const gone = await start({ db: { rows: (sql) => (sql.includes('from "qpanel"."iso_image"') ? [] : [ROW]) } })

    expect((await gone.post({ query: `{ server(id: "${ID}") { isoImage { id } } }` })).json()).toEqual({
      data: { server: { isoImage: null } }
    })
  })
})

describe('the writes of a server with its hardware', () => {
  it('creates the server and its disks in one transaction, after the image is found', async () => {
    const app = await start({ db: { rows: answering } })

    const response = await app.post({
      query: CREATE,
      variables: { input: { idDatacenter: DATACENTER_ID, name: 'web1', ...INPUT } }
    })

    expect(response.json()).toEqual({ data: { createServer: { id: ID } } })
    expect(app.fakeDb.queries[1]).toEqual(ISO_CHECK)
    expect(app.fakeDb.queries[2]?.sql).toMatch(/^insert into "qpanel"."server" /u)
    expect(app.fakeDb.queries[3]).toEqual(INSERT_DISKS)
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('needs no transaction for a server with no disk', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: CREATE, variables: { input: { idDatacenter: DATACENTER_ID, name: 'web1', disks: [] } } })

    expect(app.fakeDb.statements).toHaveLength(2)
    expect(app.fakeDb.transactions).toEqual([])
  })

  it('replaces the disks in one transaction with the update', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: INPUT } })

    expect(app.fakeDb.queries[0]).toEqual(ISO_CHECK)
    expect(app.fakeDb.queries[1]?.sql).toMatch(/^update "qpanel"."server" set /u)
    expect(app.fakeDb.queries[2]).toEqual(DELETE_DISKS)
    expect(app.fakeDb.queries[3]).toEqual(INSERT_DISKS)
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it.each([[[]], [null]])('empties the disks for %o', async (disks) => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: { disks } } })

    expect(app.fakeDb.queries[1]).toEqual(DELETE_DISKS)
    expect(app.fakeDb.statements.some((sql) => sql.startsWith('insert'))).toBe(false)
  })

  it('leaves the disks alone, with no transaction, when they are not named', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: { cpuCount: 2 } } })

    expect(app.fakeDb.statements.some((sql) => sql.includes('server_disk'))).toBe(false)
    expect(app.fakeDb.transactions).toEqual([])
  })

  it.each([
    [CREATE, { idDatacenter: DATACENTER_ID, name: 'web1', idIsoImage: ISO_ID }],
    [UPDATE, { idIsoImage: ISO_ID }]
  ])('refuses an ISO image that does not exist, writing nothing', async (query, input) => {
    const app = await start({
      db: { rows: (sql) => (sql.includes('from "qpanel"."iso_image"') ? [] : answering(sql)) }
    })

    expect((await app.post({ query, variables: { input } })).json()).toMatchObject(BAD)
    expect(app.fakeDb.statements.some((sql) => /^(insert|update)/u.test(sql))).toBe(false)
  })
})
