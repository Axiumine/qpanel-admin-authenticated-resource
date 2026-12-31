import { afterEach, describe, expect, it } from 'vitest'

import {
  RAID_MIN_DISKS,
  readDisks,
  readGpus,
  readHardware,
  readNetworkCards,
  readRaidGroups,
  SERVER_DISKS_MAX,
  SERVER_GPU_MODELS_MAX,
  SERVER_GPU_QUANTITY_MAX,
  SERVER_RAID_GROUPS_MAX
} from '../../src/modules/server/hardware.mts'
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
const GROUP_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0008'
const GPU_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0006'
const OTHER_GPU_ID = '0190aaaa-bbbb-7ccc-8ddd-eeeeffff0007'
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

// Two groups of a server: a software mirror, then a hardware stripe.
const RAID_ROWS = [
  { group_position: 0, kind: 'software', level: 'raid1', size_gb: 512, technology: 'nvme' },
  { group_position: 0, kind: 'software', level: 'raid1', size_gb: 512, technology: 'nvme' },
  { group_position: 1, kind: 'hardware', level: 'raid0', size_gb: 4000, technology: 'hdd' },
  { group_position: 1, kind: 'hardware', level: 'raid0', size_gb: 2000, technology: 'sata' }
]
const RAID_GROUPS = [
  {
    kind: 'SOFTWARE',
    level: 'RAID1',
    disks: [
      { sizeGb: 512, technology: 'NVME' },
      { sizeGb: 512, technology: 'NVME' }
    ]
  },
  {
    kind: 'HARDWARE',
    level: 'RAID0',
    disks: [
      { sizeGb: 4000, technology: 'HDD' },
      { sizeGb: 2000, technology: 'SATA' }
    ]
  }
]
const GPU_ROWS = [
  { id_gpu: GPU_ID, name: 'RTX 4090', quantity: 2 },
  { id_gpu: OTHER_GPU_ID, name: 'A100', quantity: 1 }
]
const GPUS = [
  { idGpu: GPU_ID, quantity: 2 },
  { idGpu: OTHER_GPU_ID, quantity: 1 }
]

const HARDWARE =
  'cpuCount ramGb monthlyPriceCents monthlyPriceCurrency renewalMonths disks { sizeGb technology } gpus { idGpu name quantity } isoImage { id name }'
const INPUT = {
  cpuCount: 8,
  ramGb: 32,
  monthlyPriceCents: 4950,
  monthlyPriceCurrency: 'USD',
  renewalMonths: 12,
  idIsoImage: ISO_ID,
  disks: [
    { sizeGb: 512, technology: 'NVME' },
    { sizeGb: 4000, technology: 'HDD' }
  ]
}

const answering = (sql: string): Record<string, unknown>[] => {
  if (sql.startsWith('select "size_gb"')) return DISK_ROWS
  if (sql.startsWith('insert into "qpanel"."server_raid_group"')) return [{ id: GROUP_ID }]
  if (sql.includes('from "qpanel"."server_raid_group"')) return RAID_ROWS
  if (sql.startsWith('select "qpanel"."server_gpu"')) return GPU_ROWS
  if (sql.startsWith('select "id" from "qpanel"."gpu"')) return [{ id: GPU_ID }, { id: OTHER_GPU_ID }]
  if (sql.includes('from "qpanel"."iso_image"')) return [ISO_ROW]
  if (sql.startsWith('select "name" from "qpanel"."datacenter"')) return [{ name: 'FSN1' }]

  return [ROW]
}

const CREATE = `mutation ($input: ServerInput!) { createServer(input: $input) { id } }`
const UPDATE = `mutation ($input: ServerUpdateInput!) { updateServer(id: "${ID}", input: $input) { id } }`
const BAD = { errors: [{ extensions: { code: 'BAD_USER_INPUT' } }] }

const ISO_CHECK = { sql: 'select "id" from "qpanel"."iso_image" where "id" = $1', parameters: [ISO_ID] }
const BARE = { model: null, nvmeGen: null, sataSpeedMbps: null }
const INSERT_DISKS = {
  sql: 'insert into "qpanel"."server_disk" ("size_gb", "technology", "model", "nvme_gen", "sata_speed_mbps", "id_server", "position") values ($1, $2, $3, $4, $5, $6, $7), ($8, $9, $10, $11, $12, $13, $14)',
  parameters: [512, 'nvme', null, null, null, ID, 0, 4000, 'hdd', null, null, null, ID, 1]
}
const DELETE_DISKS = {
  sql: 'delete from "qpanel"."server_disk" where "id_server" = $1 and "id_raid_group" is null',
  parameters: [ID]
}
const DELETE_GROUPS = { sql: 'delete from "qpanel"."server_raid_group" where "id_server" = $1', parameters: [ID] }
const insertGroup = (position: number, kind: string, level: string) => ({
  sql: 'insert into "qpanel"."server_raid_group" ("id_server", "position", "kind", "level") values ($1, $2, $3, $4) returning "id"',
  parameters: [ID, position, kind, level]
})
const insertGroupDisks = (first: [number, string], second: [number, string]) => ({
  sql: 'insert into "qpanel"."server_disk" ("size_gb", "technology", "model", "nvme_gen", "sata_speed_mbps", "id_server", "id_raid_group", "position") values ($1, $2, $3, $4, $5, $6, $7, $8), ($9, $10, $11, $12, $13, $14, $15, $16)',
  parameters: [...first, null, null, null, ID, GROUP_ID, 0, ...second, null, null, null, ID, GROUP_ID, 1]
})
const INSERT_GROUPS = [
  insertGroup(0, 'software', 'raid1'),
  insertGroupDisks([512, 'nvme'], [512, 'nvme']),
  insertGroup(1, 'hardware', 'raid0'),
  insertGroupDisks([4000, 'hdd'], [2000, 'sata'])
]
const GPU_CHECK = { sql: 'select "id" from "qpanel"."gpu" where "id" in ($1, $2)', parameters: [GPU_ID, OTHER_GPU_ID] }
const INSERT_GPUS = {
  sql: 'insert into "qpanel"."server_gpu" ("id_gpu", "quantity", "id_server", "position") values ($1, $2, $3, $4), ($5, $6, $7, $8)',
  parameters: [GPU_ID, 2, ID, 0, OTHER_GPU_ID, 1, ID, 1]
}
const DELETE_GPUS = { sql: 'delete from "qpanel"."server_gpu" where "id_server" = $1', parameters: [ID] }

describe('readHardware', () => {
  it('names only what the input names, and clears with a null', () => {
    expect(readHardware({})).toEqual({})

    const cleared = {
      cpuCount: null,
      ramGb: null,
      monthlyPriceCents: null,
      renewalMonths: null,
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

describe('the next renewal of a server', () => {
  const next = async (row: Record<string, unknown>) => {
    const app = await start({ db: { rows: () => [{ ...ROW, ...row }] } })

    return (await app.post({ query: `{ server(id: "${ID}") { nextRenewalOn } }` })).json()
  }

  // The clock of the test app stands at 27 November 2026.
  it('is counted from the day of purchase, from today on', async () => {
    expect(await next({ created_at: new Date('2026-01-31T23:00:00Z'), renewal_months: 1 })).toEqual({
      data: { server: { nextRenewalOn: '2026-11-30' } }
    })
  })

  it('is none until the period is known', async () => {
    expect(await next({ renewal_months: null })).toEqual({ data: { server: { nextRenewalOn: null } } })
  })
})

describe('readDisks', () => {
  const disk = { sizeGb: 1, technology: 'sata', model: null, nvmeGen: null, sataSpeedMbps: null } as const

  it('reads the list in its order, a null as no disk', () => {
    expect(readDisks(null)).toEqual([])
    expect(readDisks([disk, { sizeGb: 2, technology: 'hdd' }])).toEqual([disk, { sizeGb: 2, technology: 'hdd', ...BARE }])
    expect(SERVER_DISKS_MAX).toBe(64)
    expect(readDisks(Array.from({ length: 64 }, () => disk))).toHaveLength(64)
  })

  it('refuses a 65th disk and an empty one', () => {
    expect(() => readDisks(Array.from({ length: 65 }, () => disk))).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
    expect(() => readDisks([{ sizeGb: 0, technology: 'hdd' }])).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
  })
})

describe('the model, generation and speed of a disk', () => {
  const bad = expect.objectContaining({ code: 'BAD_USER_INPUT' })

  it('takes a model, trimmed and blank as none, a generation on NVMe and a speed on SATA', () => {
    expect(readDisks([{ sizeGb: 1, technology: 'nvme', model: ' PM9A3 ', nvmeGen: 4 }])).toEqual([
      { sizeGb: 1, technology: 'nvme', model: 'PM9A3', nvmeGen: 4, sataSpeedMbps: null }
    ])
    expect(readDisks([{ sizeGb: 1, technology: 'sata', model: '  ', sataSpeedMbps: 6000 }])).toEqual([
      { sizeGb: 1, technology: 'sata', model: null, nvmeGen: null, sataSpeedMbps: 6000 }
    ])
  })

  it.each([
    ['a generation on a SATA disk', { sizeGb: 1, technology: 'sata', nvmeGen: 4 }],
    ['a speed on an NVMe disk', { sizeGb: 1, technology: 'nvme', sataSpeedMbps: 6000 }],
    ['a generation of 0', { sizeGb: 1, technology: 'nvme', nvmeGen: 0 }],
    ['a generation of 8', { sizeGb: 1, technology: 'nvme', nvmeGen: 8 }],
    ['a speed of 0', { sizeGb: 1, technology: 'sata', sataSpeedMbps: 0 }],
    ['a model of 101 characters', { sizeGb: 1, technology: 'hdd', model: 'x'.repeat(101) }]
  ] as const)('refuses %s', (_what, disk) => {
    expect(() => readDisks([disk])).toThrow(bad)
  })
})

describe('readNetworkCards', () => {
  const card = { ports: 2, speedMbps: 25_000, model: 'ConnectX-5' }
  const bad = expect.objectContaining({ code: 'BAD_USER_INPUT' })

  it('reads the list in its order, a null as no card', () => {
    expect(readNetworkCards(null)).toEqual([])
    expect(readNetworkCards([card, { ports: 1, speedMbps: 1000 }])).toEqual([card, { ports: 1, speedMbps: 1000, model: null }])
    expect(readNetworkCards(Array.from({ length: 16 }, () => card))).toHaveLength(16)
    expect(readNetworkCards([{ ...card, ports: 128 }])).toHaveLength(1)
  })

  it.each([
    ['a 17th card', Array.from({ length: 17 }, () => card)],
    ['no port', [{ ...card, ports: 0 }]],
    ['129 ports', [{ ...card, ports: 129 }]],
    ['a speed of 0', [{ ...card, speedMbps: 0 }]],
    ['a model of 101 characters', [{ ...card, model: 'x'.repeat(101) }]]
  ])('refuses %s', (_what, cards) => {
    expect(() => readNetworkCards(cards)).toThrow(bad)
  })
})

describe('the writes of the network cards of a server', () => {
  const cards = [{ ports: 2, speedMbps: 25_000 }]

  it('replaces them in one transaction, and reads them back in their order', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: { networkCards: cards } } })

    expect(app.fakeDb.queries.slice(1, 3)).toEqual([
      { sql: 'delete from "qpanel"."server_network_card" where "id_server" = $1', parameters: [ID] },
      {
        sql: 'insert into "qpanel"."server_network_card" ("ports", "speed_mbps", "model", "id_server", "position") values ($1, $2, $3, $4, $5)',
        parameters: [2, 25_000, null, ID, 0]
      }
    ])
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])

    await app.post({ query: `{ server(id: "${ID}") { networkCards { ports speedMbps model } } }` })

    expect(app.fakeDb.statements.at(-1)).toBe(
      'select "ports", "speed_mbps", "model" from "qpanel"."server_network_card" where "id_server" = $1 order by "position"'
    )
  })

  it('creates them with the server', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: CREATE, variables: { input: { idDatacenter: DATACENTER_ID, name: 'web1', networkCards: cards } } })

    expect(app.fakeDb.statements.some((sql) => sql.startsWith('insert into "qpanel"."server_network_card"'))).toBe(true)
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })
})

describe('the CPU and the model of a server', () => {
  it('takes what the input names, and clears with a null', () => {
    const named = { model: ' R640 ', cpuKind: 'physical', cpuModel: 'EPYC', cpuCount: 2, cpuCores: 16, cpuThreads: 32 } as const

    expect(readHardware(named)).toEqual({ ...named, model: 'R640' })
    const cleared = { model: null, cpuKind: null, cpuModel: null, cpuCores: null, cpuThreads: null }
    expect(readHardware(cleared)).toEqual(cleared)
  })

  it.each([{ cpuCores: 0 }, { cpuThreads: 0 }, { model: 'x'.repeat(101) }, { cpuModel: 'x'.repeat(101) }])(
    'refuses %o',
    (input) => {
      expect(() => readHardware(input)).toThrow(expect.objectContaining({ code: 'BAD_USER_INPUT' }))
    }
  )
})

describe('readRaidGroups', () => {
  const disk = { sizeGb: 1, technology: 'sata', model: null, nvmeGen: null, sataSpeedMbps: null } as const
  const group = (level: keyof typeof RAID_MIN_DISKS, count: number) => ({
    kind: 'hardware' as const,
    level,
    disks: Array.from({ length: count }, () => disk)
  })
  const bad = expect.objectContaining({ code: 'BAD_USER_INPUT' })

  it('reads the groups in their order, a null as no group', () => {
    expect(readRaidGroups(null)).toEqual([])
    expect(readRaidGroups([group('raid1', 2), group('raid5', 3)])).toEqual([group('raid1', 2), group('raid5', 3)])
    expect(RAID_MIN_DISKS).toEqual({ raid0: 2, raid1: 2, raid5: 3, raid6: 4, raid10: 4, raid50: 6, raid60: 8 })
  })

  it.each(Object.entries(RAID_MIN_DISKS) as [keyof typeof RAID_MIN_DISKS, number][])(
    'takes %s with %i disks and refuses it with one fewer',
    (level, least) => {
      expect(readRaidGroups([group(level, least)])).toHaveLength(1)
      expect(() => readRaidGroups([group(level, least - 1)])).toThrow(bad)
    }
  )

  it('takes 16 groups and 64 disks among them, and no more', () => {
    expect(SERVER_RAID_GROUPS_MAX).toBe(16)
    expect(readRaidGroups(Array.from({ length: 16 }, () => group('raid1', 4)))).toHaveLength(16)
    expect(() => readRaidGroups(Array.from({ length: 17 }, () => group('raid1', 2)))).toThrow(bad)
    expect(() => readRaidGroups([group('raid0', 62), group('raid0', 3)])).toThrow(bad)
  })

  it('refuses an empty disk in a group', () => {
    const empty = { sizeGb: 0, technology: 'hdd' } as const

    expect(() => readRaidGroups([{ kind: 'software', level: 'raid1', disks: [disk, empty] }])).toThrow(bad)
  })
})

describe('Server.raidGroups', () => {
  it('gathers the disks of each group, in one statement', async () => {
    const app = await start({ db: { rows: answering } })
    const query = `{ server(id: "${ID}") { raidGroups { kind level disks { sizeGb technology } } } }`

    expect((await app.post({ query })).json()).toEqual({ data: { server: { raidGroups: RAID_GROUPS } } })
    expect(app.fakeDb.statements).toHaveLength(2)
    expect(app.fakeDb.statements[1]).toContain('inner join "qpanel"."server_disk"')
  })
})

describe('readGpus', () => {
  const gpu = { idGpu: GPU_ID, quantity: 1 }
  const models = (length: number) =>
    Array.from({ length }, (_, index) => ({ idGpu: `0190aaaa-bbbb-7ccc-8ddd-${String(index).padStart(12, '0')}`, quantity: 1 }))
  const bad = expect.objectContaining({ code: 'BAD_USER_INPUT' })

  it('reads the list in its order, the ids in lower case, a null as no GPU', () => {
    expect(readGpus(null)).toEqual([])
    expect(readGpus(GPUS)).toEqual(GPUS)
    expect(readGpus([{ idGpu: GPU_ID.toUpperCase(), quantity: 3 }])).toEqual([{ idGpu: GPU_ID, quantity: 3 }])
  })

  it('takes 16 models and 64 of one', () => {
    expect(SERVER_GPU_MODELS_MAX).toBe(16)
    expect(SERVER_GPU_QUANTITY_MAX).toBe(64)
    expect(readGpus(models(16))).toHaveLength(16)
    expect(readGpus([{ ...gpu, quantity: 64 }])).toEqual([{ ...gpu, quantity: 64 }])
  })

  it.each([
    ['a 17th model', models(17)],
    ['none of a model', [{ ...gpu, quantity: 0 }]],
    ['65 of a model', [{ ...gpu, quantity: 65 }]],
    ['an id that is not one', [{ ...gpu, idGpu: 'nope' }]],
    ['a model twice', [gpu, gpu]],
    ['a model twice in two spellings', [gpu, { ...gpu, idGpu: GPU_ID.toUpperCase() }]]
  ])('refuses %s', (_what, gpus) => {
    expect(() => readGpus(gpus)).toThrow(bad)
  })
})

describe('Server.disks, Server.gpus and Server.isoImage', () => {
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
          disks: INPUT.disks,
          gpus: [
            { idGpu: GPU_ID, name: 'RTX 4090', quantity: 2 },
            { idGpu: OTHER_GPU_ID, name: 'A100', quantity: 1 }
          ],
          isoImage: { id: ISO_ID, name: 'Debian' }
        }
      }
    })
    expect(app.fakeDb.queries.slice(1)).toEqual(
      expect.arrayContaining([
        {
          sql: 'select "size_gb", "technology", "model", "nvme_gen", "sata_speed_mbps" from "qpanel"."server_disk" where "id_server" = $1 and "id_raid_group" is null order by "position"',
          parameters: [ID]
        },
        {
          sql: 'select "qpanel"."server_gpu"."id_gpu", "qpanel"."gpu"."name", "qpanel"."server_gpu"."quantity" from "qpanel"."server_gpu" inner join "qpanel"."gpu" on "qpanel"."gpu"."id" = "qpanel"."server_gpu"."id_gpu" where "qpanel"."server_gpu"."id_server" = $1 order by "qpanel"."server_gpu"."position"',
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

  it('creates the server and its RAID groups in one transaction', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({
      query: CREATE,
      variables: { input: { idDatacenter: DATACENTER_ID, name: 'web1', raidGroups: RAID_GROUPS } }
    })

    expect(app.fakeDb.queries.slice(2, 6)).toEqual(INSERT_GROUPS)
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('replaces the RAID groups in one transaction, leaving the disks in no group alone', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: { raidGroups: RAID_GROUPS } } })

    expect(app.fakeDb.queries.slice(1, 6)).toEqual([DELETE_GROUPS, ...INSERT_GROUPS])
    expect(app.fakeDb.statements.some((sql) => sql.startsWith('delete from "qpanel"."server_disk"'))).toBe(false)
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it.each([[[]], [null]])('removes the RAID groups for %o', async (raidGroups) => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: { raidGroups } } })

    expect(app.fakeDb.queries[1]).toEqual(DELETE_GROUPS)
    expect(app.fakeDb.statements.some((sql) => sql.startsWith('insert'))).toBe(false)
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

describe('the writes of a server with its GPUs', () => {
  const input = { idDatacenter: DATACENTER_ID, name: 'web1', gpus: GPUS }

  it('creates the server and its GPUs in one transaction, after the models are found', async () => {
    const app = await start({ db: { rows: answering } })

    expect((await app.post({ query: CREATE, variables: { input } })).json()).toEqual({ data: { createServer: { id: ID } } })
    expect(app.fakeDb.queries[1]).toEqual(GPU_CHECK)
    expect(app.fakeDb.queries[2]?.sql).toMatch(/^insert into "qpanel"."server" /u)
    expect(app.fakeDb.queries[3]).toEqual(INSERT_GPUS)
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it('needs no transaction and no check for a server with no GPU', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: CREATE, variables: { input: { ...input, gpus: [] } } })

    expect(app.fakeDb.statements).toHaveLength(2)
    expect(app.fakeDb.transactions).toEqual([])
  })

  it('replaces the GPUs in one transaction with the update, leaving the disks alone', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: { gpus: GPUS } } })

    expect(app.fakeDb.queries[0]).toEqual(GPU_CHECK)
    expect(app.fakeDb.queries[1]?.sql).toMatch(/^update "qpanel"."server" set /u)
    expect(app.fakeDb.queries[2]).toEqual(DELETE_GPUS)
    expect(app.fakeDb.queries[3]).toEqual(INSERT_GPUS)
    expect(app.fakeDb.statements.some((sql) => sql.includes('server_disk'))).toBe(false)
    expect(app.fakeDb.transactions).toEqual(['begin', 'commit'])
  })

  it.each([[[]], [null]])('empties the GPUs for %o', async (gpus) => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: { gpus } } })

    expect(app.fakeDb.queries[1]).toEqual(DELETE_GPUS)
    expect(app.fakeDb.statements.some((sql) => sql.startsWith('insert'))).toBe(false)
  })

  it('leaves the GPUs alone when they are not named', async () => {
    const app = await start({ db: { rows: answering } })

    await app.post({ query: UPDATE, variables: { input: { disks: [] } } })

    expect(app.fakeDb.statements.some((sql) => sql.includes('server_gpu'))).toBe(false)
  })

  it.each([
    ['createServer', CREATE, input],
    ['updateServer', UPDATE, { gpus: GPUS }]
  ])('%s refuses a GPU model that does not exist, writing nothing', async (_what, query, given) => {
    const app = await start({
      db: { rows: (sql) => (sql.startsWith('select "id" from "qpanel"."gpu"') ? [{ id: GPU_ID }] : answering(sql)) }
    })

    expect((await app.post({ query, variables: { input: given } })).json()).toMatchObject(BAD)
    expect(app.fakeDb.statements.some((sql) => /^(insert|update|delete)/u.test(sql))).toBe(false)
  })
})
