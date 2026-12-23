import type { Database } from '@axiumine/qpanel-common/db/schema'
import type { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { auditEventsFor, uniqueUserAgent } from '../support/audit.mts'
import { openTestDatabase } from '../support/db.mts'
import { newRunPrefix } from '../support/gql.mts'
import { type KnockListener, openKnockListener } from '../support/knock.mts'
import { type LiveService, startLiveService } from '../support/service.mts'

/**
 * `knockServer` against the real thing: the stored sequence read as `qpanel_test_app`, the limiter on the cluster under the ACL,
 * the audit row, and the knocks, which go to a listener of this test on 127.0.0.1 and to no other host.
 */
const PREFIX = newRunPrefix()
const KNOCK = 'mutation ($idServer: ID!, $sequence: KnockSequenceKind) { knockServer(idServer: $idServer, sequence: $sequence) }'
const SET_ENDPOINT = `mutation ($idServer: ID!, $input: SshEndpointInput!) {
  setSshEndpoint(idServer: $idServer, input: $input) { idServer }
}`

let service: LiveService
let db: Kysely<Database>
let listener: KnockListener
let authorization: string
let idServer: string

beforeAll(async () => {
  db = openTestDatabase()
  listener = await openKnockListener()
  service = await startLiveService()
  authorization = (await service.login()).authorization

  const datacenter = await db
    .insertInto('datacenter')
    .values({ name: `${PREFIX}knock`, region: 'rack 1' })
    .returning('id')
    .executeTakeFirstOrThrow()
  const server = await db
    .insertInto('server')
    .values({ idDatacenter: datacenter.id, name: 'door' })
    .returning('id')
    .executeTakeFirstOrThrow()

  idServer = server.id
})

afterAll(async () => {
  await db.deleteFrom('server').where('id', '=', idServer).execute()
  await db.deleteFrom('datacenter').where('name', 'like', `${PREFIX}%`).execute()
  await service.stop()
  await listener.close()
  await db.destroy()
})

async function post(userAgent: string, query: string, variables: Record<string, unknown>) {
  const response = await fetch(`${service.url}/admin-authenticated-resource`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': userAgent, authorization },
    body: JSON.stringify({ query, variables })
  })

  return (await response.json()) as { data?: unknown; errors?: unknown }
}

describe('Mutation.knockServer', () => {
  it('knocks the stored ports of the stored host, in order, and audits each call', async () => {
    const userAgent = uniqueUserAgent('knock')
    const input = {
      host: '127.0.0.1',
      knockSequence: [
        { port: listener.tcp, protocol: 'TCP' },
        { port: listener.udp, protocol: 'UDP' }
      ],
      knockCloseSequence: [{ port: listener.udp, protocol: 'UDP' }],
      knockDelayMs: 20
    }

    expect((await post(userAgent, SET_ENDPOINT, { idServer, input })).errors).toBeUndefined()
    await expect(post(userAgent, KNOCK, { idServer })).resolves.toEqual({ data: { knockServer: true } })
    await expect(listener.got(2)).resolves.toEqual(['tcp', 'udp 0'])
    await expect(post(userAgent, KNOCK, { idServer, sequence: 'CLOSE' })).resolves.toEqual({ data: { knockServer: true } })
    await expect(listener.got(3)).resolves.toEqual(['tcp', 'udp 0', 'udp 0'])

    expect(
      (await auditEventsFor(db, userAgent)).map((event) => [event.action, event.entityType, event.entityId, event.detail])
    ).toEqual([
      ['ssh_knock_sent', 'server', idServer, { sequence: 'open' }],
      ['ssh_knock_sent', 'server', idServer, { sequence: 'close' }]
    ])
    expect(service.reported).toEqual([])
  })
})
