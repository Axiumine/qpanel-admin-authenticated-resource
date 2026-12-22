import { createKeyspace } from '@axiumine/qpanel-common/session/keyspace'
import { afterEach, describe, expect, it } from 'vitest'

import { BOOT_MESSAGES } from '../../src/boot.mts'
import type { Datastores, OpenDatastores } from '../../src/datastores.mts'
import { MAIL_NOT_SET_UP, main } from '../../src/main.mts'
import type { RunningServer } from '../../src/server.mts'
import { mailEnv, validEnv } from '../support/config.mts'
import { createFakeDb } from '../support/fakeDb.mts'
import { createFakeRedis } from '../support/fakeRedis.mts'
import { createKeyDir, type KeyDir } from '../support/masterKey.mts'

/** A logger that records both streams, tagged, so a test sees which one a line went to. */
function logTo(lines: string[]): { info(line: string): void; error(line: string): void } {
  return { info: (line) => lines.push(`info: ${line}`), error: (line) => lines.push(`error: ${line}`) }
}

let keyDir: KeyDir | undefined
let running: RunningServer | undefined

afterEach(async () => {
  await running?.stop()
  running = undefined
  keyDir?.remove()
  keyDir = undefined
})

function openFake(): { open: OpenDatastores; opened: () => number } {
  let count = 0
  const open: OpenDatastores = () => {
    count += 1

    const stores: Datastores = {
      redis: createFakeRedis({
        hashes: { [createKeyspace('qpanel_dev:').keygrip()]: { version: '1', fp: 'fp', wrapped: 'made-up-wrapped-keys' } }
      }),
      db: createFakeDb().db,
      close: () => Promise.resolve()
    }

    return Promise.resolve(stores)
  }

  return { open, opened: () => count }
}

describe('main', () => {
  it('starts the service and prints the port it listens on', async () => {
    keyDir = createKeyDir()
    const lines: string[] = []
    const { open } = openFake()

    running = await main(validEnv({ PORT: '0', QPANEL_MASTER_KEY_PATH: keyDir.valid() }), open, logTo(lines))

    expect(running).toBeDefined()
    expect(lines).toEqual([
      `info: ${MAIL_NOT_SET_UP}`,
      `info: qpanel-admin-authenticated-resource listening on port ${running?.port}`,
      'info: Master key versions loaded: 1 (current 1)'
    ])
  })

  it('lists every key version it loaded, apart from each other, and names the current one', async () => {
    keyDir = createKeyDir()
    const lines: string[] = []
    const { open } = openFake()

    running = await main(validEnv({ PORT: '0', QPANEL_MASTER_KEY_PATH: keyDir.rotated(), ...mailEnv() }), open, logTo(lines))

    expect(lines).toContain('info: Master key versions loaded: 1, 2 (current 2)')
  })

  it('says, before it listens, that mail is not set up: the variable names, no value', () => {
    expect(MAIL_NOT_SET_UP).toBe(
      'Mail is not set up (SOCKETLABS_SERVER_ID, SOCKETLABS_SERVER_APIKEY and EMAIL_FROM must all be set): requestEmailChange answers MAIL_UNAVAILABLE.'
    )
  })

  it('says nothing about mail when it is set up', async () => {
    keyDir = createKeyDir()
    const lines: string[] = []
    const { open } = openFake()

    running = await main(validEnv({ PORT: '0', QPANEL_MASTER_KEY_PATH: keyDir.valid(), ...mailEnv() }), open, logTo(lines))

    expect(lines).toEqual([
      `info: qpanel-admin-authenticated-resource listening on port ${running?.port}`,
      'info: Master key versions loaded: 1 (current 1)'
    ])
  })

  it('prints the variables at fault, and no value, when the configuration is wrong', async () => {
    const lines: string[] = []
    const { open, opened } = openFake()

    await expect(main({}, open, logTo(lines))).resolves.toBeUndefined()

    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^error: Missing environment variables: REDIS_IS_CLUSTER, /)
    expect(opened()).toBe(0)
  })

  it('prints the fixed message when the master key cannot be read', async () => {
    keyDir = createKeyDir()
    const lines: string[] = []
    const { open, opened } = openFake()

    await expect(
      main(validEnv({ PORT: '0', QPANEL_MASTER_KEY_PATH: keyDir.missing(), ...mailEnv() }), open, logTo(lines))
    ).resolves.toBeUndefined()

    expect(lines).toEqual([`error: ${BOOT_MESSAGES.MASTER_KEY_UNREADABLE}`])
    expect(opened()).toBe(0)
  })

  it('prints the variable, and no part of its value, when SESSION_VERIFY_KEY is no key, and closes what it opened', async () => {
    keyDir = createKeyDir()
    const lines: string[] = []
    const { open, opened } = openFake()

    await expect(
      main(
        validEnv({ PORT: '0', QPANEL_MASTER_KEY_PATH: keyDir.valid(), SESSION_VERIFY_KEY: 'LEAKED-MARKER-7f3a', ...mailEnv() }),
        open,
        logTo(lines)
      )
    ).resolves.toBeUndefined()

    expect(lines).toEqual(['error: SESSION_VERIFY_KEY is not base64 of 32 bytes'])
    expect(opened()).toBe(1)
  })

  it('prints a datastore failure as a name and a code, never the driver text', async () => {
    keyDir = createKeyDir()
    const lines: string[] = []
    const open: OpenDatastores = () =>
      Promise.reject(Object.assign(new Error('connect ECONNREFUSED 192.0.2.201:6379'), { code: 'ECONNREFUSED' }))

    await expect(
      main(validEnv({ PORT: '0', QPANEL_MASTER_KEY_PATH: keyDir.valid(), ...mailEnv() }), open, logTo(lines))
    ).resolves.toBeUndefined()

    expect(lines).toEqual(['error: Startup failed (Error ECONNREFUSED)'])
  })
})
