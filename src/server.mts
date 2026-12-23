import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { readMasterKeyRing } from '@axiumine/qpanel-common/encryption/masterKeyRing'
import { assertRedisNamespace } from '@axiumine/qpanel-common/session/keygrip'
import { createKeyspace } from '@axiumine/qpanel-common/session/keyspace'
import { createSessionVerifier } from '@axiumine/qpanel-common/session/sessionSignature'

import { type App, createApp } from './app.mts'
import { BootError } from './boot.mts'
import type { Config } from './config.mts'
import type { AppDeps } from './context.mts'
import type { OpenDatastores } from './datastores.mts'
import { type ErrorReporter, logError } from './errors/report.mts'
import { MODULES } from './graphql/modules.mts'
import { selectOne } from './health/health.mts'
import { createMailSender } from './mail/createSender.mts'
import { createMailer, type SendMail } from './mail/mailer.mts'
import { createPasswordHasher, type PasswordHasher } from './modules/account/passwords.mts'
import { createGeocoder } from './modules/datacenter/geocoder.mts'

export interface RunningServer {
  /** The Koa application and Apollo server, for a test that needs to look inside. */
  readonly app: App
  /** The port it listens on (the real one when the config asked for 0). */
  readonly port: number
  /** The versions of the master key this process read at boot, and the one that wraps new secrets. Numbers, never a key. */
  readonly keyVersions: { readonly current: number; readonly loaded: readonly number[] }
  /** Stops accepting requests, finishes Apollo, closes both datastores. */
  stop(): Promise<void>
}

/** The master key file, or a `BootError` with a fixed message: the reader's own message and cause stay unread. */
function loadMasterKeyRing(path: string): ReturnType<typeof readMasterKeyRing> {
  try {
    return readMasterKeyRing(path)
  } catch {
    throw new BootError('MASTER_KEY_UNREADABLE')
  }
}

/** Binds the port. `once` rejects with the `error` event when it comes first (EADDRINUSE, EACCES), and leaves no listener behind. */
async function listen(server: Server, port: number, host: string): Promise<void> {
  const listening = once(server, 'listening')

  server.listen({ port, host })
  await listening
}

/** Binds the app to a port. Apollo is stopped when the port cannot be bound, so a failed boot leaves nothing running. */
async function serve(app: App, port: number, host: string): Promise<Server> {
  const handle = app.koa.callback()
  const server = createServer((request, response) => void handle(request, response))

  try {
    await listen(server, port, host)
  } catch (error) {
    await app.apollo.stop()
    throw error
  }

  return server
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
}

/**
 * Boots the service, failing fast and in this order, so the cheapest check comes first and nothing is open when it fails:
 *
 * 1. the master key ring, read from `QPANEL_MASTER_KEY_PATH` (a `BootError` with a fixed message when it cannot be);
 * 2. the datastores, opened;
 * 3. the Redis namespace, which must hold the Keygrip record the services seeded (`assertRedisNamespace`): a `REDIS_KEY`
 *    that names an empty namespace would make every request answer 498 while the service reports itself healthy;
 * 4. PostgreSQL, answering `SELECT 1` as the app role;
 * 5. Apollo, started, and the port, bound.
 *
 * A failure after the datastores are open closes them before it is rethrown.
 */
export async function startServer(
  config: Config,
  open: OpenDatastores,
  report: ErrorReporter = logError,
  options: {
    healthTimeoutMs?: number
    passwords?: PasswordHasher
    sendMail?: SendMail
    now?: () => number
    fetch?: typeof globalThis.fetch
  } = {}
): Promise<RunningServer> {
  const { passwords = createPasswordHasher(), sendMail, now = Date.now, fetch = globalThis.fetch, ...appOptions } = options
  const masterKeyRing = loadMasterKeyRing(config.masterKeyPath)
  const stores = await open(config, report)

  try {
    const keys = createKeyspace(config.redisKey, createSessionVerifier(config.sessionVerifyKey))

    await assertRedisNamespace(stores.redis, keys)
    await selectOne(stores.db)

    const deps: AppDeps = {
      redis: stores.redis,
      db: stores.db,
      keys,
      masterKeyRing,
      now,
      passwords,
      mail:
        config.mail === undefined
          ? undefined
          : createMailer({
              send: sendMail ?? createMailSender(config.mail),
              report,
              from: config.mail.from,
              platformName: config.mail.platformName,
              appOrigin: config.mail.appOrigin
            }),
      geocode: createGeocoder({ fetch, report }),
      report
    }
    const app = await createApp(deps, {
      modules: MODULES,
      introspection: config.introspection,
      trustProxy: config.trustProxy,
      ...appOptions
    })
    const server = await serve(app, config.port, config.host)

    return {
      app,
      port: (server.address() as AddressInfo).port,
      keyVersions: { current: masterKeyRing.current, loaded: [...masterKeyRing.keys.keys()] },
      async stop() {
        await close(server)
        await app.apollo.stop()
        await stores.close()
      }
    }
  } catch (error) {
    await stores.close()
    throw error
  }
}
