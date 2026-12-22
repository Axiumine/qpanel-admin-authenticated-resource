import { RATE_LIMITS } from '@axiumine/qpanel-common/session/rateLimit'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ERROR_DEFINITIONS } from '../../src/errors/codes.mts'
import { startTestApp, type TestApp } from '../support/app.mts'
import { type KnockListener, openKnockListener } from '../support/knock.mts'
import { KEYS, liveSession } from '../support/session.mts'

const SERVER = '0198c3f0-0000-7000-8000-000000000001'
const USER_AGENT = 'qpanel-test/knock'
const KNOCK = 'mutation ($idServer: ID!, $sequence: KnockSequenceKind) { knockServer(idServer: $idServer, sequence: $sequence) }'
const SELECT =
  'select "host", "knock_sequence", "knock_close_sequence", "knock_delay_ms", "id_jump_user" from "qpanel"."ssh_access" where "id_server" = $1'
const AUDIT =
  'insert into "qpanel"."audit_event" ("action", "entity_type", "entity_id", "ip", "user_agent", "detail") values ($1, $2, $3, $4, $5, $6)'

let listener: KnockListener
let running: TestApp | undefined

beforeEach(async () => {
  listener = await openKnockListener()
})

afterEach(async () => {
  await running?.stop()
  running = undefined
  await listener.close()
})

/** The row of an endpoint on this machine that opens with a TCP knock and a UDP one, and closes with the UDP one. */
function endpoint(changes: Record<string, unknown> = {}) {
  return {
    host: '127.0.0.1',
    knock_sequence: [`${String(listener.tcp)}/tcp`, `${String(listener.udp)}/udp`],
    knock_close_sequence: [`${String(listener.udp)}/udp`],
    knock_delay_ms: 20,
    id_jump_user: null,
    ...changes
  }
}

async function start(
  row: Record<string, unknown> | undefined,
  config: { failsOn?: RegExp; counted?: number } = {}
): Promise<TestApp> {
  const limiter = KEYS.rateLimit('ssh-knock', '1')

  running = await startTestApp({
    redis: { ...liveSession(1800), ...(config.counted === undefined ? {} : { counters: { [limiter]: config.counted } }) },
    db: {
      ...(config.failsOn === undefined ? {} : { failsOn: config.failsOn }),
      rows: (sql) => (sql.startsWith('select "host"') && row !== undefined ? [row] : [])
    }
  })

  return running
}

async function knock(app: TestApp, variables: Record<string, string> = {}) {
  const response = await app.post({ query: KNOCK, variables: { idServer: SERVER, ...variables } }, { 'user-agent': USER_AGENT })

  return { text: response.text, body: response.json() as { data?: unknown; errors?: { extensions: { code: string } }[] } }
}

const refusal = (code: keyof typeof ERROR_DEFINITIONS) => ({
  data: null,
  errors: [{ message: ERROR_DEFINITIONS[code].message, extensions: { code } }]
})

describe('Mutation.knockServer', () => {
  it('sends the stored opening sequence, in order, after writing the audit row', async () => {
    const app = await start(endpoint())

    expect((await knock(app)).body).toEqual({ data: { knockServer: true } })
    await expect(listener.got(2)).resolves.toEqual(['tcp', 'udp 0'])
    expect(app.fakeDb.queries.map((query) => query.sql)).toEqual([SELECT, AUDIT])
    expect(app.fakeDb.queries[0]?.parameters).toEqual([SERVER])
    expect(app.fakeDb.queries[1]?.parameters).toEqual([
      'ssh_knock_sent',
      'server',
      SERVER,
      '127.0.0.1',
      USER_AGENT,
      '{"sequence":"open"}'
    ])
  })

  it('sends the closing sequence when asked, and says so in the audit row', async () => {
    const app = await start(endpoint({ knock_delay_ms: null }))

    expect((await knock(app, { sequence: 'CLOSE' })).body).toEqual({ data: { knockServer: true } })
    await expect(listener.got(1)).resolves.toEqual(['udp 0'])
    expect(app.fakeDb.queries[1]?.parameters[5]).toBe('{"sequence":"close"}')
  })

  it('takes no host and no port from the caller', async () => {
    const app = await start(endpoint())
    const response = await app.post({ query: `mutation { knockServer(idServer: "${SERVER}", host: "127.0.0.2") }` })

    expect((response.json() as { errors: unknown[] }).errors).toHaveLength(1)
    expect(app.fakeDb.statements).toEqual([])
  })

  it('answers NOT_FOUND for a server with no SSH endpoint, and for an id that is none', async () => {
    const app = await start(undefined)

    expect((await knock(app)).body).toEqual(refusal('NOT_FOUND'))
    expect((await knock(app, { idServer: 'made-up' })).body).toEqual(refusal('NOT_FOUND'))
    expect(app.fakeDb.statements).toEqual([SELECT])
  })

  it.each([
    ['is reached through a jump user', { id_jump_user: SERVER }, 'OPEN'],
    ['has no opening sequence', { knock_sequence: [] }, 'OPEN'],
    ['has no closing sequence', { knock_close_sequence: [] }, 'CLOSE'],
    // one connect timeout of 500 ms and one pause: a millisecond over what a call may take
    ['has a pause too long to send in time', { knock_delay_ms: 24_501 }, 'OPEN']
  ])('answers BAD_USER_INPUT, and sends and audits nothing, when the server %s', async (_what, changes, sequence) => {
    const app = await start(endpoint(changes))

    expect((await knock(app, { sequence })).body).toEqual(refusal('BAD_USER_INPUT'))
    expect(app.fakeDb.statements).toEqual([SELECT])
    expect(listener.knocks).toEqual([])
  })

  it('takes a pause that fits the time exactly', async () => {
    // 500 ms for the TCP knock and 24.5 s of pause: not sent here, only accepted up to the audit row, which fails
    const app = await start(endpoint({ knock_delay_ms: 24_500 }), { failsOn: /audit_event/u })

    expect((await knock(app)).body.errors?.map((error) => error.extensions.code)).toEqual(['INTERNAL_SERVER_ERROR'])
  })

  it('sends nothing when the audit row cannot be written', async () => {
    const app = await start(endpoint(), { failsOn: /audit_event/u })

    expect((await knock(app)).body.errors?.map((error) => error.extensions.code)).toEqual(['INTERNAL_SERVER_ERROR'])
    expect(listener.knocks).toEqual([])
  })

  it('answers false, audits nothing and names no host when the name has no address', async () => {
    const host = `made-up-${'x'.repeat(70)}`
    const app = await start(endpoint({ host }))
    const { body, text } = await knock(app)

    expect(body).toEqual({ data: { knockServer: false } })
    expect(text).not.toContain(host)
    expect(app.fakeDb.statements).toEqual([SELECT])
    expect(app.reported).toEqual([])
  })

  it('answers RATE_LIMITED past the tenth knock of the minute, without reading the server', async () => {
    const app = await start(endpoint(), { counted: RATE_LIMITS.sshKnock.limit })

    expect((await knock(app)).body).toEqual(refusal('RATE_LIMITED'))
    expect(app.fakeDb.statements).toEqual([])
    expect(listener.knocks).toEqual([])
  })

  it('lets the tenth knock of the minute through', async () => {
    const app = await start(endpoint(), { counted: RATE_LIMITS.sshKnock.limit - 1 })

    expect((await knock(app)).body).toEqual({ data: { knockServer: true } })
    expect(RATE_LIMITS.sshKnock).toEqual({ bucket: 'ssh-knock', limit: 10, windowSeconds: 60 })
  })
})
