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
}

const FIELDS =
  'id cpuCount ramGb monthlyPriceCents monthlyPriceCurrency renewalMonths renewalDate disks { sizeGb technology } isoImage { id name }'
const CREATE_SERVER = `mutation ($input: ServerInput!) { createServer(input: $input) { ${FIELDS} } }`
const UPDATE_SERVER = `mutation ($id: ID!, $input: ServerUpdateInput!) { updateServer(id: $id, input: $input) { ${FIELDS} } }`
const CREATE_ISO = 'mutation ($input: IsoImageInput!) { createIsoImage(input: $input) { id name } }'
const DELETE_ISO = 'mutation ($id: ID!) { deleteIsoImage(id: $id) }'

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
      renewalMonths: 48,
      renewalDate: '2028-02-29'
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

    const cleared = { cpuCount: null, ramGb: null, monthlyPriceCents: null, renewalMonths: null, renewalDate: null }
    const emptied = await run(UPDATE_SERVER, { id, input: { ...cleared, idIsoImage: null, disks: [] } })

    expect(emptied.data).toEqual({ updateServer: { id, ...cleared, monthlyPriceCurrency: 'USD', disks: [], isoImage: null } })
    expect((await run(DELETE_ISO, { id: image.id })).data).toEqual({ deleteIsoImage: true })
  })

  it('refuses a name of an ISO image already taken, whatever its case', async () => {
    await isoImage()

    expect(codesOf(await run(CREATE_ISO, { input: { name: `${PREFIX}DEBIAN` } }))).toEqual(['CONFLICT'])
  })
})
