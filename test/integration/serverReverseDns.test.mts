import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { openTestDatabase } from '../support/db.mts'
import { codesOf, gql, newRunPrefix } from '../support/gql.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * The reverse DNS names of a server against the real thing: PostgreSQL as `qpanel_test_app` (the unique address, the trigger
 * that drops a name with its address, the transaction) and the Redis cluster as `qpanel_dev` (the session). Every datacenter
 * carries this file's run prefix. A test deletes what it made.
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
}

const FIELDS = 'id publicIpv4 publicIpv6 publicReverseDns { address name }'
const CREATE_SERVER = `mutation ($input: ServerInput!) { createServer(input: $input) { ${FIELDS} } }`
const UPDATE_SERVER = `mutation ($id: ID!, $input: ServerUpdateInput!) { updateServer(id: $id, input: $input) { ${FIELDS} } }`

const run = (query: string, variables: Record<string, unknown>) => gql(service, authorization, query, variables)

async function datacenter(): Promise<string> {
  const row = await db
    .insertInto('datacenter')
    .values({ name: `${PREFIX}dc`, region: 'rack 1' })
    .returning('id')
    .executeTakeFirstOrThrow()

  return row.id
}

describe('the reverse DNS of a server, for real', () => {
  it('is written, read back, replaced and dropped with its address', async () => {
    const input = {
      idDatacenter: await datacenter(),
      name: 'web1',
      publicIpv4: ['203.0.113.5'],
      publicIpv6: ['2001:0DB8::/64'],
      publicReverseDns: [
        { address: '2001:db8::/64', name: 'Six.Example.com.' },
        { address: '203.0.113.5', name: 'four.example.com' }
      ]
    }

    const created = await run(CREATE_SERVER, { input })
    const server = created.data!['createServer'] as { id: string; publicReverseDns: unknown }

    expect(server.publicReverseDns).toEqual([
      { address: '203.0.113.5', name: 'four.example.com' },
      { address: '2001:db8::/64', name: 'six.example.com' }
    ])

    const moved = await run(UPDATE_SERVER, { id: server.id, input: { publicIpv4: ['203.0.113.6'] } })

    expect(moved.data).toMatchObject({
      updateServer: { publicReverseDns: [{ address: '2001:db8::/64', name: 'six.example.com' }] }
    })

    const replaced = await run(UPDATE_SERVER, {
      id: server.id,
      input: { publicReverseDns: [{ address: '203.0.113.6', name: 'next.example.com' }] }
    })

    expect(replaced.data).toMatchObject({
      updateServer: { publicReverseDns: [{ address: '203.0.113.6', name: 'next.example.com' }] }
    })
  })

  it('refuses a name of an address the server does not hold, and writes nothing of the update', async () => {
    const created = await run(CREATE_SERVER, {
      input: { idDatacenter: await datacenter(), name: 'web1', publicIpv4: ['203.0.113.5'] }
    })
    const { id } = created.data!['createServer'] as { id: string }

    const refused = await run(UPDATE_SERVER, {
      id,
      input: { publicIpv4: ['203.0.113.7'], publicReverseDns: [{ address: '203.0.113.5', name: 'four.example.com' }] }
    })

    expect(codesOf(refused)).toEqual(['BAD_USER_INPUT'])
    expect((await run(UPDATE_SERVER, { id, input: {} })).data).toMatchObject({
      updateServer: { publicIpv4: ['203.0.113.5'], publicReverseDns: [] }
    })
  })
})
