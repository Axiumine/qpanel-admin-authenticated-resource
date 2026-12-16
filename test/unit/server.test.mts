import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { ApolloServer } from '@apollo/server'
import { KeygripError, SessionInputError } from '@axiumine/qpanel-common/session/errors'
import { createKeyspace } from '@axiumine/qpanel-common/session/keyspace'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BOOT_MESSAGES, BootError } from '../../src/boot.mts'
import type { Config } from '../../src/config.mts'
import { readConfig } from '../../src/config.mts'
import type { Datastores, OpenDatastores } from '../../src/datastores.mts'
import type { SendMail } from '../../src/mail/mailer.mts'
import { createPasswordHasher } from '../../src/modules/account/passwords.mts'
import { type RunningServer, startServer } from '../../src/server.mts'
import { mailEnv, validEnv } from '../support/config.mts'
import { createFakeDb, type FakeDbOptions } from '../support/fakeDb.mts'
import { createFakeRedis, type FakeRedisOptions } from '../support/fakeRedis.mts'
import { createKeyDir, type KeyDir } from '../support/masterKey.mts'
import { liveSession, TOKEN } from '../support/session.mts'
import { OTHER_SIGNER, OTHER_VERIFY_KEY, sealed, TEST_SIGNING_KEY, TEST_VERIFY_KEY } from '../support/sessionKeys.mts'

const PREFIX = 'qpanel_dev:'
const NAMESPACE_RECORD = createKeyspace(PREFIX).keygrip()

let keyDir: KeyDir
let running: RunningServer | undefined

beforeEach(() => {
  keyDir = createKeyDir()
})

afterEach(async () => {
  await running?.stop()
  running = undefined
  keyDir.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function config(overrides: Record<string, string | undefined> = {}): Config {
  return readConfig(validEnv({ PORT: '0', REDIS_KEY: PREFIX, QPANEL_MASTER_KEY_PATH: keyDir.valid(), ...overrides }))
}

/** The Keygrip record the namespace check looks for, plus whatever else the test seeds. */
function seeded(extra: FakeRedisOptions = {}): FakeRedisOptions {
  const keygrip = { [NAMESPACE_RECORD]: { version: '1', fp: 'fp', wrapped: 'made-up-wrapped-keys' } }

  return { ...extra, hashes: { ...keygrip, ...extra.hashes } }
}

interface Opened {
  readonly open: OpenDatastores
  readonly events: string[]
  readonly redis: ReturnType<typeof createFakeRedis>
  readonly fake: ReturnType<typeof createFakeDb>
}

function opener(redisOptions: FakeRedisOptions = seeded(), dbFails = false, db: FakeDbOptions = {}): Opened {
  const events: string[] = []
  const redis = createFakeRedis(redisOptions)
  const fake = createFakeDb({ fails: dbFails, ...db })
  const open: OpenDatastores = () => {
    events.push('open')

    const stores: Datastores = {
      redis,
      db: fake.db,
      close() {
        events.push('close')

        return Promise.resolve()
      }
    }

    return Promise.resolve(stores)
  }

  return { open, events, redis, fake }
}

describe('startServer: the master key ring is read first, and fails with a fixed message', () => {
  it.each([
    ['missing', () => keyDir.missing()],
    ['a symlink', () => keyDir.link()],
    ['readable by group and others', () => keyDir.looseMode()],
    ['not a ring', () => keyDir.invalid('LEAKED-MARKER-7f3a')]
  ])('refuses a key file that is %s, opens no datastore and says nothing of it', async (_label, path) => {
    const { open, events } = opener()
    const file = path()

    const failure = await startServer(config({ QPANEL_MASTER_KEY_PATH: file }), open).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(BootError)
    expect((failure as BootError).message).toBe(BOOT_MESSAGES.MASTER_KEY_UNREADABLE)
    expect((failure as BootError).message).not.toContain(file)
    expect((failure as BootError).message).not.toContain('LEAKED-MARKER-7f3a')
    expect((failure as BootError).cause).toBeUndefined()
    expect(events).toEqual([])
  })
})

describe('startServer: the datastores are checked before the port is bound', () => {
  it('closes the datastores and fails when the Redis namespace holds no Keygrip record', async () => {
    const { open, events } = opener({})

    await expect(startServer(config(), open)).rejects.toBeInstanceOf(KeygripError)
    expect(events).toEqual(['open', 'close'])
  })

  it('closes the datastores and fails when PostgreSQL does not answer SELECT 1', async () => {
    const { open, events } = opener(seeded(), true)

    await expect(startServer(config(), open)).rejects.toThrow('postgres is down')
    expect(events).toEqual(['open', 'close'])
  })

  it('stops Apollo, closes the datastores and fails when the port is taken', async () => {
    const taken = createServer()

    await new Promise<void>((resolve) => taken.listen(0, resolve))

    try {
      const { open, events } = opener()
      const port = String((taken.address() as AddressInfo).port)
      const stopApollo = vi.spyOn(ApolloServer.prototype, 'stop')

      await expect(startServer(config({ PORT: port }), open)).rejects.toMatchObject({ code: 'EADDRINUSE' })
      expect(stopApollo).toHaveBeenCalledTimes(1)
      expect(events).toEqual(['open', 'close'])
    } finally {
      await new Promise((resolve) => taken.close(resolve))
    }
  })
})

describe('startServer: the key the sessions are read with', () => {
  const SESSION_KEY = createKeyspace(PREFIX).session(TOKEN)
  const FIELDS = { adminId: '1', email: 'admin@example.test' }

  /** The status and the error codes the service answers a session query with, for a session hash as Redis holds it. */
  async function answerFor(hash: Record<string, string>, env: Record<string, string | undefined> = {}) {
    const { open } = opener(seeded({ hashes: { [SESSION_KEY]: hash }, ttls: { [SESSION_KEY]: 600 } }))

    running = await startServer(config(env), open)

    const response = await fetch(`http://127.0.0.1:${running.port}/admin-authenticated-resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ query: '{ session { expiresAt } }' })
    })
    const body = (await response.json()) as { errors?: { extensions: { code: string } }[] }

    return { status: response.status, codes: body.errors?.map((error) => error.extensions.code) }
  }

  it('reads a session that was sealed with the key whose public half SESSION_VERIFY_KEY holds', async () => {
    expect(await answerFor(sealed(SESSION_KEY, FIELDS))).toEqual({ status: 200, codes: undefined })
  })

  it.each([
    ['no signature', FIELDS],
    ['a signature of another key', OTHER_SIGNER.seal(SESSION_KEY, FIELDS)],
    ['a signature made for another key', sealed(createKeyspace(PREFIX).session('access:made-up-other-token'), FIELDS)],
    ['a field added after the signature', { ...sealed(SESSION_KEY, FIELDS), role: 'admin' }],
    ['a field changed after the signature', { ...sealed(SESSION_KEY, FIELDS), email: 'someone@example.test' }]
  ])('answers 498 for a session hash with %s, as for a token nobody issued', async (_label, hash) => {
    expect(await answerFor(hash)).toEqual({ status: 498, codes: ['UNAUTHENTICATED'] })
  })

  it('refuses a session sealed with a key that is not the one SESSION_VERIFY_KEY names', async () => {
    expect(await answerFor(sealed(SESSION_KEY, FIELDS), { SESSION_VERIFY_KEY: OTHER_VERIFY_KEY })).toEqual({
      status: 498,
      codes: ['UNAUTHENTICATED']
    })
  })

  it('holds no signing key: SESSION_SIGNING_KEY in the environment is not read, and a session sealed by it is read all the same', async () => {
    const withSigningKey = await answerFor(sealed(SESSION_KEY, FIELDS), { SESSION_SIGNING_KEY: TEST_SIGNING_KEY })

    expect(withSigningKey).toEqual({ status: 200, codes: undefined })
    expect(JSON.stringify(config({ SESSION_SIGNING_KEY: TEST_SIGNING_KEY }))).not.toContain(TEST_SIGNING_KEY)
  })

  it.each([
    ['text that is no base64', 'LEAKED-MARKER-7f3a'],
    ['base64 of 31 bytes', Buffer.alloc(31, 3).toString('base64')],
    ['base64 of 33 bytes', Buffer.alloc(33, 3).toString('base64')],
    ['base64 without its padding', TEST_VERIFY_KEY.replace(/=+$/u, '')],
    ['base64 with a space in it', ` ${TEST_VERIFY_KEY}`]
  ])(
    'refuses %s as SESSION_VERIFY_KEY, names the variable, quotes none of it and closes the datastores',
    async (_label, value) => {
      const { open, events } = opener()
      const failure = await startServer(config({ SESSION_VERIFY_KEY: value }), open).catch((error: unknown) => error)

      expect(failure).toBeInstanceOf(SessionInputError)
      expect((failure as SessionInputError).message).toBe('SESSION_VERIFY_KEY is not base64 of 32 bytes')
      expect((failure as SessionInputError).message).not.toContain(value.trim())
      expect(events).toEqual(['open', 'close'])
    }
  )
})

describe('startServer: the running service', () => {
  it('listens on the port it was given and reports the real one when asked for port 0', async () => {
    const { open } = opener()

    running = await startServer(config(), open)

    expect(running.port).toBeGreaterThan(0)
    expect((await fetch(`http://127.0.0.1:${running.port}/health`)).status).toBe(200)
  })

  // 127.0.0.2 is another loopback address: a socket bound to 127.0.0.1 refuses it, one bound to every interface answers.
  it('listens on 127.0.0.1 only, unless HOST says otherwise', async () => {
    const { open } = opener()

    running = await startServer(config(), open)

    expect((await fetch(`http://127.0.0.1:${running.port}/health`)).status).toBe(200)
    await expect(fetch(`http://127.0.0.2:${running.port}/health`)).rejects.toThrow()
  })

  it('listens on the address HOST names', async () => {
    const { open } = opener()

    running = await startServer(config({ HOST: '0.0.0.0' }), open)

    expect((await fetch(`http://127.0.0.2:${running.port}/health`)).status).toBe(200)
  })

  it('serves an authenticated query with the real clock', async () => {
    const { open } = opener(seeded(liveSession(600, undefined, createKeyspace(PREFIX))))
    const before = Date.now()

    running = await startServer(config({ REDIS_KEY: PREFIX }), open)

    const response = await fetch(`http://127.0.0.1:${running.port}/admin-authenticated-resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ query: '{ session { expiresAt } }' })
    })
    const expiresAt = Date.parse(
      ((await response.json()) as { data: { session: { expiresAt: string } } }).data.session.expiresAt
    )

    expect(response.status).toBe(200)
    expect(expiresAt).toBeGreaterThanOrEqual(before + 600_000)
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 600_000)
  })

  it('serves an authenticated query with the clock it was given, for a test that needs another date', async () => {
    const { open } = opener(seeded(liveSession(600, undefined, createKeyspace(PREFIX))))
    const instant = Date.UTC(1000, 2, 1, 12)

    running = await startServer(config({ REDIS_KEY: PREFIX }), open, undefined, { now: () => instant })

    const response = await fetch(`http://127.0.0.1:${running.port}/admin-authenticated-resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ query: '{ session { expiresAt } }' })
    })

    expect(await response.json()).toStrictEqual({ data: { session: { expiresAt: new Date(instant + 600_000).toISOString() } } })
  })

  it('hands the keyspace of REDIS_KEY to the requests', async () => {
    const { open, redis } = opener(seeded(liveSession(600, undefined, createKeyspace(PREFIX))))

    running = await startServer(config(), open)
    await fetch(`http://127.0.0.1:${running.port}/admin-authenticated-resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ query: '{ session { expiresAt } }' })
    })

    expect(redis.calls).toContain(`hGetAll ${createKeyspace(PREFIX).session(TOKEN)}`)
  })

  it('passes NODE_ENV=production on: introspection is off', async () => {
    const { open } = opener(seeded(liveSession(600, undefined, createKeyspace(PREFIX))))

    running = await startServer(config({ NODE_ENV: 'production' }), open)

    const response = await fetch(`http://127.0.0.1:${running.port}/admin-authenticated-resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ query: '{ __schema { queryType { name } } }' })
    })

    expect(response.status).toBe(400)
  })

  it('passes TRUST_PROXY on to Koa', async () => {
    const trusting = await startServer(config({ TRUST_PROXY: '1' }), opener().open)
    const sceptical = await startServer(config(), opener().open)

    try {
      expect([trusting.app.koa.proxy, sceptical.app.koa.proxy]).toEqual([true, false])
    } finally {
      await trusting.stop()
      await sceptical.stop()
    }
  })

  it('passes the health timeout on: a probe that hangs makes /health answer 503 within it', async () => {
    const { open, redis } = opener()

    redis.ping = () => new Promise<never>(() => undefined)
    running = await startServer(config(), open, undefined, { healthTimeoutMs: 50 })

    const response = await fetch(`http://127.0.0.1:${running.port}/health`)

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ status: 'unavailable', redis: false, postgres: true })
  })

  it('reports a masked error to the logger by default, as a name and a code', async () => {
    const write = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { open, redis } = opener()
    const hGetAll = redis.hGetAll.bind(redis)

    redis.hGetAll = (key) => (key === NAMESPACE_RECORD ? hGetAll(key) : Promise.reject(new Error('redis is down')))
    running = await startServer(config(), open)

    const response = await fetch(`http://127.0.0.1:${running.port}/admin-authenticated-resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ query: '{ session { expiresAt } }' })
    })

    expect(response.status).toBe(500)
    expect(write).toHaveBeenCalledWith('Unhandled error', { name: 'Error' })
  })

  it('stops the port, Apollo and the datastores, and refuses new connections after', async () => {
    const { open, events } = opener()
    const stopApollo = vi.spyOn(ApolloServer.prototype, 'stop')

    running = await startServer(config(), open)

    const { port } = running

    await running.stop()
    running = undefined

    expect(stopApollo).toHaveBeenCalledTimes(1)
    expect(events).toEqual(['open', 'close'])
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow()
  })

  it('does not wait for a request that is still running when it stops', async () => {
    const { open, redis } = opener()
    let pinged = false

    redis.ping = () => {
      pinged = true

      return new Promise<never>(() => undefined)
    }
    running = await startServer(config(), open, undefined, { healthTimeoutMs: 20_000 })

    const pending = fetch(`http://127.0.0.1:${running.port}/health`).catch(() => 'reset')

    await vi.waitFor(() => expect(pinged).toBe(true))

    const outcome = await Promise.race([
      running.stop().then(() => 'stopped'),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 5000))
    ])

    running = undefined
    expect(outcome).toBe('stopped')
    await expect(pending).resolves.toBe('reset')
  })

  it('leaves SIGINT and SIGTERM to the process entry: Apollo installs no handler of its own', async () => {
    const { open } = opener()

    running = await startServer(config(), open)

    expect(
      (running.app.apollo as unknown as { internals: { stopOnTerminationSignals: boolean } }).internals.stopOnTerminationSignals
    ).toBe(false)
  })
})

describe('startServer: the password hasher', () => {
  const CURRENT = 'Current-Passw0rd!'
  const CHANGE = `mutation {
    changePassword(currentPassword: "${CURRENT}", newPassword: "Brand-New-Passw0rd!") { endedSessions signedOut }
  }`

  /** The service over fakes, whose `admin` row holds a hash of `CURRENT`, asked to change the password. Answers the new hash it wrote. */
  async function newHashWrittenBy(options?: Parameters<typeof startServer>[3]): Promise<unknown> {
    const stored = await createPasswordHasher(4).hash(CURRENT)
    const { open, fake } = opener(seeded(liveSession(600, undefined, createKeyspace(PREFIX))), false, {
      rows: (sql) =>
        sql.startsWith('select "password_hash"')
          ? [{ password_hash: stored, email: 'admin@example.test', password_changed_at: new Date(0), updated_at: new Date(0) }]
          : sql.startsWith('update')
            ? [{ id: 1 }]
            : []
    })

    running = await startServer(config(), open, undefined, options)

    const response = await fetch(`http://127.0.0.1:${running.port}/admin-authenticated-resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ query: CHANGE })
    })

    expect(await response.json()).toEqual({ data: { changePassword: { endedSessions: 0, signedOut: true } } })

    return fake.queries.find((query) => query.sql.startsWith('update'))?.parameters[0]
  }

  it('hashes with bcrypt at 14 rounds when no hasher is injected', async () => {
    expect(await newHashWrittenBy()).toMatch(/^\$2[aby]\$14\$/u)
  })

  it('uses the hasher it is given', async () => {
    const injected = { hash: () => Promise.resolve('made-up-new-hash'), verify: () => Promise.resolve(true) }

    expect(await newHashWrittenBy({ passwords: injected })).toBe('made-up-new-hash')
  })
})

describe('startServer: the mail of an email change', () => {
  const REQUEST = `mutation {
    requestEmailChange(newEmail: "new.address@example.test", currentPassword: "Current-Passw0rd!")
  }`

  async function requestChange(mail: Record<string, string | undefined>, options?: Parameters<typeof startServer>[3]) {
    const stored = await createPasswordHasher(4).hash('Current-Passw0rd!')
    const { open } = opener(seeded(liveSession(600, undefined, createKeyspace(PREFIX))), false, {
      rows: (sql) =>
        sql.startsWith('select "password_hash"')
          ? [{ password_hash: stored, email: 'admin@example.test', password_changed_at: new Date(0), updated_at: new Date(0) }]
          : []
    })

    running = await startServer(config(mail), open, undefined, { passwords: createPasswordHasher(4), ...options })

    const response = await fetch(`http://127.0.0.1:${running.port}/admin-authenticated-resource`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ query: REQUEST })
    })

    return (await response.json()) as { data: unknown; errors?: { extensions: { code: string } }[] }
  }

  it('answers MAIL_UNAVAILABLE when mail is not set up', async () => {
    const answer = await requestChange({})

    expect(answer.errors?.map((error) => error.extensions.code)).toEqual(['MAIL_UNAVAILABLE'])
  })

  it('sends both mails through the sender it is given, from the configured sender and on the configured origin', async () => {
    const send = vi.fn<SendMail>(() => Promise.resolve({ ok: true }))
    const answer = await requestChange(mailEnv(), { sendMail: send })

    expect(answer).toEqual({ data: { requestEmailChange: true } })
    expect(send.mock.calls.map(([message]) => [message.from, message.fromName, message.to])).toEqual([
      ['noreply@example.test', 'Made-up Panel', 'admin@example.test'],
      ['noreply@example.test', 'Made-up Panel', 'new.address@example.test']
    ])
    expect(send.mock.calls[1]?.[0].text).toMatch(/https:\/\/panel\.example\.test\/confirm-email\?token=[A-Za-z0-9_-]{43}\n/u)
  })

  it('posts to SocketLabs with the configured server id and API key when no sender is injected', async () => {
    const real = globalThis.fetch
    const posted: { url: string; body: { serverId: number; apiKey: string } }[] = []

    vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input)

      if (!url.startsWith('https://inject.socketlabs.com/')) return real(input, init)

      posted.push({ url, body: JSON.parse(String(init?.body)) as { serverId: number; apiKey: string } })

      return Promise.resolve(new Response(JSON.stringify({ ErrorCode: 'Success' }), { status: 200 }))
    })

    const answer = await requestChange(mailEnv())

    expect(answer).toEqual({ data: { requestEmailChange: true } })
    expect(posted.map((request) => request.url)).toEqual(Array<string>(2).fill('https://inject.socketlabs.com/api/v1/email'))
    expect(posted.map((request) => [request.body.serverId, request.body.apiKey])).toEqual(
      Array<[number, string]>(2).fill([12345, 'x-made-up-socketlabs-api-key'])
    )
  })

  it('answers MAIL_FAILED when SocketLabs refuses, and reports the result name only', async () => {
    const send = vi.fn<SendMail>(() => Promise.resolve({ ok: false, code: 'InvalidAuthentication' }))
    const answer = await requestChange(mailEnv(), { sendMail: send })

    expect(answer.errors?.map((error) => error.extensions.code)).toEqual(['MAIL_FAILED'])
  })
})
