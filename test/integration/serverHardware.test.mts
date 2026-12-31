import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The hardware, the price and the ISO image of a server against the real thing: PostgreSQL as `qpanel_test_app` (the checks, the
 * unique name, the restrict of an image, the cascade of the disks, the transaction) and the Redis cluster as `qpanel_dev` (the
 * session). Every datacenter and ISO image carries this file's run prefix. A test deletes what it made.
 */
const PREFIX = newRunPrefix()

let service: LiveService
let db: Kysely<Database>
let authorization: string

beforeAll(async () => {
  db = openTestDatabase()
  service = await startLiveService()
  authorization = (await service.login()).authorization
})

afterAll(async () => {
  await clean()
  await service.stop()
  await db.destroy()
})

afterEach(clean)

async function clean() {
  const datacenters = await db.selectFrom('datacenter').select('id').where('name', 'like', `${PREFIX}%`).execute()

  if (datacenters.length > 0) {
    await db
      .deleteFrom('server')
      .where(
        'idDatacenter',
        'in',
        datacenters.map((row) => row.id)
      )
      .execute()
  }

  await db.deleteFrom('datacenter').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('isoImage').where('name', 'like', `${PREFIX}%`).execute()
  await db.deleteFrom('gpu').where('name', 'like', `${PREFIX}%`).execute()
}

const FIELDS =
  'id cpuCount ramGb monthlyPriceCents monthlyPriceCurrency renewalMonths disks { sizeGb technology } isoImage { id name }'
const CREATE_SERVER = `mutation ($input: ServerInput!) { createServer(input: $input) { ${FIELDS} } }`
const UPDATE_SERVER = `mutation ($id: ID!, $input: ServerUpdateInput!) { updateServer(id: $id, input: $input) { ${FIELDS} } }`
const CREATE_ISO = 'mutation ($input: IsoImageInput!) { createIsoImage(input: $input) { id name } }'
const DELETE_ISO = 'mutation ($id: ID!) { deleteIsoImage(id: $id) }'
const CREATE_GPU = 'mutation ($input: GpuInput!) { createGpu(input: $input) { id name } }'
const UPDATE_GPU = 'mutation ($id: ID!, $input: GpuInput!) { updateGpu(id: $id, input: $input) { id name } }'
const DELETE_GPU = 'mutation ($id: ID!) { deleteGpu(id: $id) }'
const SERVER_GPUS = 'query ($id: ID!) { server(id: $id) { gpus { idGpu name quantity } } }'
const MODELS = 'query ($search: String) { gpus(search: $search) { total items { name } } }'

const run = (query: string, variables: Record<string, unknown>) => gql(service, authorization, query, variables)

async function datacenter(): Promise<string> {
  const row = await db
    .insertInto('datacenter')
    .values({ name: `${PREFIX}dc`, region: 'rack 1' })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

const isoImage = async () =>
  (await run(CREATE_ISO, { input: { name: `${PREFIX}debian` } })).data!['createIsoImage'] as { id: string; name: string }

const gpu = async (name: string) =>
  (await run(CREATE_GPU, { input: { name: `${PREFIX}${name}` } })).data!['createGpu'] as { id: string; name: string }

describe('the GPUs of a server, for real', () => {
  it('are written, read back with the names, renamed and replaced, and hold their models', async () => {
    const first = await gpu('rtx')
    const second = await gpu('a100')
    const gpus = [
      { idGpu: first.id, quantity: 4 },
      { idGpu: second.id, quantity: 1 }
    ]

    expect((await run(MODELS, { search: PREFIX })).data).toEqual({
      gpus: { total: 2, items: [{ name: second.name }, { name: first.name }] }
    })

    const created = await run(CREATE_SERVER, { input: { idDatacenter: await datacenter(), name: 'web1', gpus } })
    const { id } = created.data!['createServer'] as { id: string }

    expect(codesOf(await run(DELETE_GPU, { id: first.id }))).toEqual(['CONFLICT'])

    const renamed = `${PREFIX}rtx 5090`
    await run(UPDATE_GPU, { id: first.id, input: { name: renamed } })

    expect((await run(SERVER_GPUS, { id })).data).toEqual({
      server: {
        gpus: [
          { idGpu: first.id, name: renamed, quantity: 4 },
          { idGpu: second.id, name: second.name, quantity: 1 }
        ]
      }
    })

    await run(UPDATE_SERVER, { id, input: { gpus: [{ idGpu: second.id, quantity: 2 }] } })

    expect((await run(SERVER_GPUS, { id })).data).toEqual({
      server: { gpus: [{ idGpu: second.id, name: second.name, quantity: 2 }] }
    })
    expect((await run(DELETE_GPU, { id: first.id })).data).toEqual({ deleteGpu: true })
  })

  it('refuses a model that does not exist, and a name already taken whatever its case', async () => {
    await gpu('rtx')

    expect(codesOf(await run(CREATE_GPU, { input: { name: `${PREFIX}RTX` } }))).toEqual(['CONFLICT'])

    const gpus = [{ idGpu: '01900000-0000-7000-8000-000000000000', quantity: 1 }]

    expect(codesOf(await run(CREATE_SERVER, { input: { idDatacenter: await datacenter(), name: 'web1', gpus } }))).toEqual([
      'BAD_USER_INPUT'
    ])
  })
})

describe('the hardware of a server, for real', () => {
  it('is written, read back, replaced and cleared, and holds its ISO image', async () => {
    const image = await isoImage()
    const disks = [
      { sizeGb: 512, technology: 'NVME' },
      { sizeGb: 4000, technology: 'HDD' },
      { sizeGb: 960, technology: 'SATA' }
    ]
    const hardware = {
      cpuCount: 8,
      ramGb: 32,
      monthlyPriceCents: 4950,
      monthlyPriceCurrency: 'USD',
      renewalMonths: 48
    }

    const created = await run(CREATE_SERVER, {
      input: { idDatacenter: await datacenter(), name: 'web1', idIsoImage: image.id, disks, ...hardware }
    })
    const server = created.data!['createServer'] as { id: string }
    const { id } = server

    expect(server).toEqual({ id, ...hardware, disks, isoImage: image })
    expect(codesOf(await run(DELETE_ISO, { id: image.id }))).toEqual(['CONFLICT'])

    const replaced = await run(UPDATE_SERVER, { id, input: { disks: [disks[2]] } })

    expect(replaced.data).toEqual({ updateServer: { id, ...hardware, disks: [disks[2]], isoImage: image } })

    const cleared = { cpuCount: null, ramGb: null, monthlyPriceCents: null, renewalMonths: null }
    const emptied = await run(UPDATE_SERVER, { id, input: { ...cleared, idIsoImage: null, disks: [] } })

    expect(emptied.data).toEqual({ updateServer: { id, ...cleared, monthlyPriceCurrency: 'USD', disks: [], isoImage: null } })
    expect((await run(DELETE_ISO, { id: image.id })).data).toEqual({ deleteIsoImage: true })
  })

  it('keeps several RAID groups beside the disks in none, and replaces each of the two lists apart', async () => {
    const fields = 'id disks { sizeGb technology } raidGroups { kind level disks { sizeGb technology } }'
    const nvme = { sizeGb: 512, technology: 'NVME' }
    const hdd = { sizeGb: 4000, technology: 'HDD' }
    const mirror = { kind: 'SOFTWARE', level: 'RAID1', disks: [nvme, nvme] }
    const parity = { kind: 'HARDWARE', level: 'RAID5', disks: [hdd, hdd, hdd] }
    const update = `mutation ($id: ID!, $input: ServerUpdateInput!) { updateServer(id: $id, input: $input) { ${fields} } }`

    const created = await run(`mutation ($input: ServerInput!) { createServer(input: $input) { ${fields} } }`, {
      input: { idDatacenter: await datacenter(), name: 'raid1', disks: [hdd], raidGroups: [mirror, parity] }
    })
    const server = created.data!['createServer'] as { id: string }
    const { id } = server

    expect(server).toEqual({ id, disks: [hdd], raidGroups: [mirror, parity] })

    const regrouped = await run(update, { id, input: { raidGroups: [parity] } })

    expect(regrouped.data).toEqual({ updateServer: { id, disks: [hdd], raidGroups: [parity] } })

    const loose = await run(update, { id, input: { disks: [nvme] } })

    expect(loose.data).toEqual({ updateServer: { id, disks: [nvme], raidGroups: [parity] } })

    const emptied = await run(update, { id, input: { disks: [], raidGroups: [] } })

    expect(emptied.data).toEqual({ updateServer: { id, disks: [], raidGroups: [] } })
    expect(codesOf(await run(update, { id, input: { raidGroups: [{ ...parity, disks: [hdd, hdd] }] } }))).toEqual([
      'BAD_USER_INPUT'
    ])
  })

  it('keeps the model, the CPU, the disk details and the network cards, and holds a physical CPU to its counts', async () => {
    const fields =
      'id model cpuKind cpuModel cpuCount cpuCores cpuThreads disks { model nvmeGen sataSpeedMbps } networkCards { ports speedMbps model }'
    const update = `mutation ($id: ID!, $input: ServerUpdateInput!) { updateServer(id: $id, input: $input) { ${fields} } }`
    const cpu = { cpuKind: 'PHYSICAL', cpuModel: 'EPYC', cpuCount: 2, cpuCores: 16, cpuThreads: 32 }
    const cards = [{ ports: 2, speedMbps: 25_000, model: 'ConnectX-5' }]
    const nvme = { sizeGb: 960, technology: 'NVME', model: 'PM9A3', nvmeGen: 4 }
    const created = await run(CREATE_SERVER, {
      input: { idDatacenter: await datacenter(), name: 'cpu1', model: 'R640', ...cpu, disks: [nvme], networkCards: cards }
    })
    const { id } = created.data!['createServer'] as { id: string }

    expect((await run(`query ($id: ID!) { server(id: $id) { ${fields} } }`, { id })).data).toEqual({
      server: {
        id,
        model: 'R640',
        ...cpu,
        disks: [{ model: 'PM9A3', nvmeGen: 4, sataSpeedMbps: null }],
        networkCards: cards
      }
    })
    expect(codesOf(await run(update, { id, input: { cpuCores: null } }))).toEqual(['BAD_USER_INPUT'])
    expect(codesOf(await run(update, { id, input: { cpuKind: 'VIRTUAL' } }))).toEqual(['BAD_USER_INPUT'])

    const virtual = { cpuKind: 'VIRTUAL', cpuCores: null, cpuThreads: null, networkCards: [] }

    expect((await run(update, { id, input: virtual })).data).toMatchObject({ updateServer: { id, ...virtual } })
  })

  it('refuses a name of an ISO image already taken, whatever its case', async () => {
    await isoImage()

    expect(codesOf(await run(CREATE_ISO, { input: { name: `${PREFIX}DEBIAN` } }))).toEqual(['CONFLICT'])
  })
})
