import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import type { MasterKeyRing } from '@axiumine/qpanel-common/encryption/masterKeyRing'

import { type App, type AppOptions, createApp } from '../../src/app.mts'
import type { AppDeps } from '../../src/context.mts'
import type { GraphQLModule } from '../../src/graphql/module.mts'
import { MODULES } from '../../src/graphql/modules.mts'
import type { Mailer } from '../../src/mail/mailer.mts'
import { createPasswordHasher } from '../../src/modules/account/passwords.mts'
import type { Geocode } from '../../src/modules/datacenter/geocoder.mts'
import { createFakeDb, type FakeDb, type FakeDbOptions } from './fakeDb.mts'
import { createFakeRedis, type FakeRedis, type FakeRedisOptions } from './fakeRedis.mts'
import { KEYS, liveSession, NOW, TOKEN } from './session.mts'

export interface TestApp {
  readonly app: App
  readonly url: string
  readonly redis: FakeRedis
  readonly fakeDb: FakeDb
  readonly reported: unknown[]
  /** POSTs a body (an object is sent as JSON) with the access token of `TOKEN` unless told otherwise. */
  post(
    body: unknown,
    headers?: Record<string, string>
  ): Promise<{ status: number; headers: Headers; text: string; json: () => unknown }>
  stop(): Promise<void>
}

export interface TestAppOptions {
  readonly redis?: FakeRedisOptions
  readonly dbFails?: boolean
  /** What the fake PostgreSQL answers (rows by SQL) and refuses. */
  readonly db?: FakeDbOptions
  /** The mails of an email change; none by default, as a server with no mail set up. */
  readonly mail?: Mailer
  /** The place search; one that finds nothing by default. No test reaches OpenStreetMap. */
  readonly geocode?: Geocode
  /** The master key ring of the service: empty by default (nothing encrypts or decrypts), a throwaway one for the secret tests. */
  readonly masterKeyRing?: MasterKeyRing
  readonly modules?: readonly GraphQLModule[]
  readonly options?: Partial<AppOptions>
}

/** The real Koa and Apollo stack over fakes of the two datastores, listening on an ephemeral port. */
export async function startTestApp(config: TestAppOptions = {}): Promise<TestApp> {
  const redis = createFakeRedis(config.redis ?? liveSession(1800))
  const fakeDb = createFakeDb({ fails: config.dbFails === true, ...config.db })
  const reported: unknown[] = []
  const deps: AppDeps = {
    redis,
    db: fakeDb.db,
    keys: KEYS,
    masterKeyRing: config.masterKeyRing ?? { current: 1, keys: new Map() },
    now: () => NOW,
    // bcrypt at 4 rounds, the cheapest it allows: the hash a test verifies against is made with the same cost
    passwords: createPasswordHasher(4),
    mail: config.mail,
    geocode: config.geocode ?? (() => Promise.resolve([])),
    report: (error) => reported.push(error)
  }
  const app = await createApp(deps, {
    modules: config.modules ?? MODULES,
    introspection: true,
    trustProxy: false,
    healthTimeoutMs: 200,
    ...config.options
  })
  const server: Server = createServer(app.koa.callback())

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  return {
    app,
    url,
    redis,
    fakeDb,
    reported,
    async post(body, headers = {}) {
      const response = await fetch(`${url}/admin-authenticated-resource`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body)
      })
      const text = await response.text()

      return { status: response.status, headers: response.headers, text, json: () => JSON.parse(text) as unknown }
    },
    async stop() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
      await app.apollo.stop()
      await fakeDb.db.destroy()
    }
  }
}
