import { randomBytes } from 'node:crypto'

import { ADMIN_ID } from '@thedoctorweb_agency/qpanel-common/db/schema'
import { seedKeygrip } from '@thedoctorweb_agency/qpanel-common/session/keygrip'
import { createKeyspace, type Keyspace } from '@thedoctorweb_agency/qpanel-common/session/keyspace'
import { createSession } from '@thedoctorweb_agency/qpanel-common/session/lifecycle'

import { readConfig } from '../../src/config.mts'
import { openDatastores } from '../../src/datastores.mts'
import type { SendMail } from '../../src/mail/mailer.mts'
import { createPasswordHasher } from '../../src/modules/account/passwords.mts'
import { type RunningServer, startServer } from '../../src/server.mts'
import { mailEnv } from './config.mts'
import { testDatabaseUrl } from './db.mts'
import { loadTestEnv } from './env.mts'
import { createKeyDir, type KeyDir } from './masterKey.mts'
import { openRedisTestRun, type RedisTestRun } from './redis.mts'

export interface LiveService {
  readonly run: RedisTestRun
  readonly keys: Keyspace
  readonly server: RunningServer
  readonly url: string
  /** Every masked error the service reported, in order. */
  readonly reported: unknown[]
  /** A session as the login service writes it, under this run's prefix. Returns the `Authorization` header value. */
  login(adminId?: string): Promise<{ authorization: string; accessKey: string }>
  stop(): Promise<void>
}

/**
 * The real service, started the way `src/index.mts` starts it, against the LAN datastores: `qpanel_test` as
 * `qpanel_test_app` and the Redis cluster as `qpanel_dev` under a prefix of this run's own.
 *
 * - The Keygrip record is seeded under the prefix with a throwaway key encryption key, because `startServer` refuses a
 *   namespace nobody seeded. The record is deleted with the run.
 * - Sessions are written with qpanel-common's own `createSession`, never by hand.
 * - The master key file is a throwaway under the OS temp directory.
 * - **No test reaches SocketLabs.** The mail variables are overwritten whatever the environment holds: made-up ones with a `sendMail`
 *   the test hands in, empty ones (mail not set up) without it.
 * - `now` replaces the clock (`Date.now`), for the test of a figure that depends on today's date.
 * - Nothing here reads, writes or counts rows of any table: a test that needs the `admin` row takes the admin lock (`test/support/db.mts`).
 *
 * `koa-utils`' Redis client is a singleton built from `REDIS_*` when it first loads, so a test file starts at most one of
 * these, and starts it only after `loadTestEnv()` ran (this function calls it first).
 */
export async function startLiveService(
  options: { seedNamespace?: boolean; sendMail?: SendMail; now?: () => number } = {}
): Promise<LiveService> {
  loadTestEnv()

  const databaseUrl = testDatabaseUrl()
  const run = await openRedisTestRun()
  const keys = createKeyspace(run.prefix)
  let keyDir: KeyDir | undefined

  try {
    if (options.seedNamespace !== false) await seedKeygrip(run.cluster, keys, randomBytes(32))

    keyDir = createKeyDir()

    const config = readConfig({
      ...process.env,
      REDIS_KEY: run.prefix,
      DATABASE_URL: databaseUrl,
      QPANEL_MASTER_KEY_PATH: keyDir.valid(),
      NODE_ENV: 'test',
      PORT: '0',
      ...(options.sendMail === undefined
        ? { SOCKETLABS_SERVER_ID: '', SOCKETLABS_SERVER_APIKEY: '', EMAIL_FROM: '' }
        : mailEnv())
    })
    const reported: unknown[] = []
    // bcrypt at 4 rounds, the cheapest it allows: the tests make the `admin` hash they sign in against with the same cost
    const server = await startServer(config, openDatastores, (error) => reported.push(error), {
      passwords: createPasswordHasher(4),
      ...(options.sendMail === undefined ? {} : { sendMail: options.sendMail }),
      ...(options.now === undefined ? {} : { now: options.now })
    })

    return {
      run,
      keys,
      server,
      url: `http://127.0.0.1:${server.port}`,
      reported,
      async login(adminId = ADMIN_ID) {
        const { accessToken } = await createSession(run.cluster, keys, {
          adminId,
          claims: { email: 'admin@example.test' },
          rememberMe: false
        })

        return { authorization: `Bearer access:${accessToken}`, accessKey: keys.session(`access:${accessToken}`) }
      },
      async stop() {
        await server.stop()
        await run.close()
        keyDir?.remove()
      }
    }
  } catch (error) {
    await run.close()
    keyDir?.remove()
    throw error
  }
}
