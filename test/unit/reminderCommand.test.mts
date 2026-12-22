import type { DatabaseOptions } from '@axiumine/qpanel-common/db/createDatabase'
import { createDatabase } from '@axiumine/qpanel-common/db/createDatabase'
import * as Sentry from '@sentry/node'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { loadEnvFiles } from '../../src/env.mts'
import { logError } from '../../src/errors/report.mts'
import { createMailSender } from '../../src/mail/createSender.mts'
import type { SendMail } from '../../src/mail/mailer.mts'
import {
  APPLICATION_NAME,
  COMMAND_DEPS,
  type CommandDeps,
  type CommandProcess,
  EXIT,
  runDomainReminders
} from '../../src/reminders/command.mts'
import { mailEnv } from '../support/config.mts'
import { createFakeDb, type FakeDbOptions } from '../support/fakeDb.mts'

/** The reminder command over fakes: what it prints, what it exits with, and what it opens and closes. No mail leaves. */
const NOW = Date.parse('2026-12-21T06:00:00.000Z')
const DATABASE_URL = 'postgresql://qpanel_dev_app:x-made-up-db-password@postgres.test:5432/qpanel_dev'

const DOMAIN = {
  id: 'a',
  name: 'made-up.example.test',
  expires_on: '2026-12-28',
  auto_renew: false,
  registrar_name: 'Made-up Registrar'
}

afterEach(() => {
  vi.restoreAllMocks()
})

interface Harness {
  readonly deps: CommandDeps
  readonly lines: { info: string[]; error: string[] }
  readonly opened: DatabaseOptions[]
  readonly destroyed: () => number
  readonly send: ReturnType<typeof vi.fn<SendMail>>
  readonly captured: unknown[]
  run(env?: Record<string, string | undefined>): Promise<number>
  readonly proc: { env: NodeJS.ProcessEnv; on: ReturnType<typeof vi.fn>; exit: ReturnType<typeof vi.fn> }
}

function harness(options: { db?: FakeDbOptions; accepted?: boolean; due?: boolean } = {}): Harness {
  const lines = { info: [] as string[], error: [] as string[] }
  const opened: DatabaseOptions[] = []
  const captured: unknown[] = []
  const send = vi.fn<SendMail>(() => Promise.resolve(options.accepted === false ? { ok: false, code: 'Timeout' } : { ok: true }))
  const fake = createFakeDb({
    rows: (sql) => {
      if (sql.includes('from "qpanel"."domain" ')) return options.due === false ? [] : [DOMAIN]

      return sql.includes('from "qpanel"."admin"') ? [{ email: 'admin@example.test' }] : []
    },
    ...options.db
  })
  const deps: CommandDeps = {
    loadEnvFiles: vi.fn(),
    fetch: vi.fn(() => Promise.reject(new Error('no Infisical in a test'))),
    sentry: {
      init: vi.fn(),
      httpIntegration: vi.fn(() => ({ name: 'Http' })),
      onUnhandledRejectionIntegration: vi.fn(() => ({ name: 'Rejection' })),
      captureException: (error: unknown) => captured.push(error)
    } as unknown as CommandDeps['sentry'],
    flush: vi.fn(() => Promise.resolve(true)),
    createDatabase: (database) => {
      opened.push(database)

      return fake.db
    },
    createSender: vi.fn(() => send),
    report: vi.fn(),
    now: () => NOW,
    log: { info: (line) => lines.info.push(line), error: (line) => lines.error.push(line) }
  }
  const proc = { env: {} as NodeJS.ProcessEnv, on: vi.fn(), exit: vi.fn() }

  return {
    deps,
    lines,
    opened,
    destroyed: () => fake.destroyed.count,
    send,
    captured,
    proc,
    async run(env = {}) {
      Object.assign(proc.env, { DATABASE_URL, ...mailEnv(), ...env })

      return await runDomainReminders(proc, deps)
    }
  }
}

describe('runDomainReminders', () => {
  it('names the exit codes: 0 done, 1 the mail refused, 2 the run failed', () => {
    expect(EXIT).toStrictEqual({ OK: 0, MAIL_FAILED: 1, FAILED: 2 })
  })

  it('sends what is due over one connection of its own, closes it, says so without a name or an address, and exits 0', async () => {
    const run = harness()

    await expect(run.run()).resolves.toBe(0)

    expect(run.deps.loadEnvFiles).toHaveBeenCalledTimes(1)
    expect(run.opened).toStrictEqual([
      { connectionString: DATABASE_URL, max: 1, applicationName: 'qpanel-domain-reminders', onPoolError: run.deps.report }
    ])
    expect(APPLICATION_NAME).toBe('qpanel-domain-reminders')
    expect(run.deps.createSender).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: 12_345, apiKey: 'x-made-up-socketlabs-api-key' })
    )
    expect(run.send).toHaveBeenCalledTimes(1)
    expect(run.send.mock.calls[0]?.[0]).toMatchObject({
      from: 'noreply@example.test',
      fromName: 'Made-up Panel',
      to: 'admin@example.test',
      subject: 'Made-up Panel: 1 domain expires soon'
    })
    expect(run.lines).toStrictEqual({ info: ['Domain reminders: sent, 1 domain(s).'], error: [] })
    expect(run.destroyed()).toBe(1)
    expect(run.deps.flush).toHaveBeenCalledWith(2000)
    expect(run.deps.fetch).not.toHaveBeenCalled()
  })

  it('exits 0 with nothing to send, and mails nobody', async () => {
    const run = harness({ due: false })

    await expect(run.run()).resolves.toBe(0)
    expect(run.lines).toStrictEqual({ info: ['Domain reminders: nothing to send.'], error: [] })
    expect(run.send).not.toHaveBeenCalled()
    expect(run.destroyed()).toBe(1)
  })

  it('exits 1 when the mail is not accepted, and reports why', async () => {
    const run = harness({ accepted: false })

    await expect(run.run()).resolves.toBe(1)
    expect(run.lines).toStrictEqual({
      info: [],
      error: ['Domain reminders: the mail was not accepted, 1 domain(s) will be reported again.']
    })
    expect(run.deps.report).toHaveBeenCalledWith(expect.objectContaining({ name: 'MailSendError', code: 'Timeout' }))
    expect(run.destroyed()).toBe(1)
  })

  it.each([
    ['no database URL', { DATABASE_URL: undefined }, 'Domain reminders: Missing environment variables: DATABASE_URL'],
    [
      'no mail',
      { SOCKETLABS_SERVER_APIKEY: '' },
      'Domain reminders: Mail is not set up: SOCKETLABS_SERVER_ID, SOCKETLABS_SERVER_APIKEY and EMAIL_FROM must all be set'
    ]
  ])('exits 2 with %s, before anything is opened', async (_label, env, line) => {
    const run = harness()

    await expect(run.run(env)).resolves.toBe(2)
    expect(run.lines.error).toStrictEqual([line])
    expect(run.opened).toStrictEqual([])
    expect(run.captured).toHaveLength(1)
    expect(run.deps.flush).toHaveBeenCalledWith(2000)
  })

  it('exits 2 when PostgreSQL fails, closes the pool, and prints no text of the error', async () => {
    const run = harness({ db: { fails: true, failure: Object.assign(new Error('a text of the driver'), { code: '08006' }) } })

    await expect(run.run()).resolves.toBe(2)
    expect(run.lines.error).toStrictEqual(['Domain reminders: the run failed (Error 08006)'])
    expect(run.destroyed()).toBe(1)
    expect(run.captured).toHaveLength(1)
  })

  it('takes the settings of Infisical first, and exits 2 when the load fails', async () => {
    const run = harness()

    await expect(
      run.run({
        INFISICAL_URL: 'https://vault.invalid',
        INFISICAL_CLIENT_ID: 'identity',
        INFISICAL_CLIENT_SECRET: 'made-up identity password',
        INFISICAL_PROJECT_ID: 'project',
        INFISICAL_ENVIRONMENT: 'dev'
      })
    ).resolves.toBe(2)
    expect(run.deps.fetch).toHaveBeenCalled()
    expect(run.lines.error[0]).toMatch(/^Domain reminders: /u)
    expect(run.opened).toStrictEqual([])
  })

  it('runs with the settings only Infisical holds, and says what it took without a value', async () => {
    const run = harness({ due: false })
    const folder = { DATABASE_URL, ...mailEnv() }

    vi.mocked(run.deps.fetch).mockImplementation((_url, init) =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve(
            init.method === 'POST'
              ? { accessToken: 'made-up token' }
              : { secrets: Object.entries(folder).map(([secretKey, secretValue]) => ({ secretKey, secretValue })) }
          )
      })
    )

    Object.assign(run.proc.env, {
      INFISICAL_URL: 'https://vault.invalid',
      INFISICAL_CLIENT_ID: 'identity',
      INFISICAL_CLIENT_SECRET: 'made-up identity password',
      INFISICAL_PROJECT_ID: 'project',
      INFISICAL_ENVIRONMENT: 'dev'
    })

    await expect(runDomainReminders(run.proc as unknown as CommandProcess, run.deps)).resolves.toBe(0)
    expect(run.opened[0]?.connectionString).toBe(DATABASE_URL)
    expect(run.lines.info).toHaveLength(2)
    expect(run.lines.info[0]).toContain('DATABASE_URL')
    expect(run.lines.info.join(' ')).not.toContain('x-made-up')
  })

  it('starts Sentry when there is a DSN', async () => {
    const run = harness()

    await run.run({ DSN: 'https://public@sentry.invalid/1' })

    expect(run.deps.sentry.init).toHaveBeenCalledTimes(1)
  })

  it('takes over what nothing catches, and ends such a process as a failed run', async () => {
    const run = harness({ due: false })

    vi.spyOn(console, 'error').mockImplementation(() => {})
    await run.run()

    expect(run.proc.on.mock.calls.map(([event]) => event)).toStrictEqual(['unhandledRejection', 'uncaughtException'])

    const uncaught = run.proc.on.mock.calls[0]?.[1] as (error: unknown) => void

    uncaught(new Error('made up'))
    await vi.waitFor(() => {
      expect(run.proc.exit).toHaveBeenCalledWith(2)
    })
  })

  it('is built from the real environment, database, sender, reporter and clock', async () => {
    expect(COMMAND_DEPS).toStrictEqual({
      loadEnvFiles,
      fetch,
      sentry: Sentry,
      flush: Sentry.flush,
      createDatabase,
      createSender: createMailSender,
      report: logError,
      now: Date.now,
      log: console
    })
  })
})
