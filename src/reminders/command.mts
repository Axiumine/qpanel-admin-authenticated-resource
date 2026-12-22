import type { EventEmitter } from 'node:events'

import type { InfisicalFetch } from '@axiumine/qpanel-common/config/infisical'
import { createDatabase, type DatabaseOptions } from '@axiumine/qpanel-common/db/createDatabase'
import type { Database } from '@axiumine/qpanel-common/db/schema'
import * as Sentry from '@sentry/node'
import type { Kysely } from 'kysely'

import { describeBootFailure } from '../boot.mts'
import { readReminderConfig, type ReminderConfig } from '../config.mts'
import { loadEnvFiles } from '../env.mts'
import { type ErrorReporter, logError } from '../errors/report.mts'
import { FLUSH_TIMEOUT_MS, type SentryApi, startSentry, watchUncaught } from '../errors/sentry.mts'
import { loadFromInfisical, REMINDER_INFISICAL_NAMES } from '../infisical.mts'
import { createMailSender } from '../mail/createSender.mts'
import { createMailer, type SendMail } from '../mail/mailer.mts'
import { sendDomainReminders } from './reminders.mts'

/** The exit codes of the command, which the systemd unit reads. */
export const EXIT = {
  /** Nothing to report, or the mail was accepted and recorded. */
  OK: 0,
  /** The mail was not accepted: nothing is recorded, and the next run tries again. */
  MAIL_FAILED: 1,
  /** The run could not be done: the configuration, PostgreSQL, no admin account, or anything unexpected. */
  FAILED: 2
} as const

export const APPLICATION_NAME = 'qpanel-domain-reminders'

/** The process as the command sees it. */
export interface CommandProcess extends Pick<EventEmitter, 'on'> {
  readonly env: NodeJS.ProcessEnv
  exit(code: number): void
}

/** What the command is built from, so a test can hand it fakes. */
export interface CommandDeps {
  readonly loadEnvFiles: () => unknown
  readonly fetch: InfisicalFetch
  readonly sentry: SentryApi & { captureException(error: unknown): unknown }
  readonly flush: (timeout: number) => PromiseLike<boolean>
  readonly createDatabase: (options: DatabaseOptions) => Kysely<Database>
  readonly createSender: typeof createMailSender
  readonly report: ErrorReporter
  readonly now: () => number
  readonly log: { info(line: string): void; error(line: string): void }
}

export const COMMAND_DEPS: CommandDeps = {
  loadEnvFiles,
  fetch,
  sentry: Sentry,
  flush: Sentry.flush,
  createDatabase,
  createSender: createMailSender,
  report: logError,
  now: Date.now,
  log: console
}

/** One run over an open database, and the line that says what it did. No domain name and no address is printed. */
async function remind(db: Kysely<Database>, send: SendMail, { mail }: ReminderConfig, deps: CommandDeps): Promise<number> {
  const mailer = createMailer({
    send,
    report: deps.report,
    from: mail.from,
    platformName: mail.platformName,
    appOrigin: mail.appOrigin
  })
  const result = await sendDomainReminders(db, mailer, deps.now())

  if (result.outcome === 'nothing') {
    deps.log.info('Domain reminders: nothing to send.')

    return EXIT.OK
  }

  if (result.outcome === 'sent') {
    deps.log.info(`Domain reminders: sent, ${String(result.domains)} domain(s).`)

    return EXIT.OK
  }

  deps.log.error(`Domain reminders: the mail was not accepted, ${String(result.domains)} domain(s) will be reported again.`)

  return EXIT.MAIL_FAILED
}

/**
 * `node src/cli/domainReminders.mts`: the environment as the service loads it (env files, then Infisical), PostgreSQL and mail,
 * one run, and the exit code. A failure prints one line with no value in it.
 */
export async function runDomainReminders(proc: CommandProcess, deps: CommandDeps = COMMAND_DEPS): Promise<number> {
  // What nothing catches ends the process too, as a run that could not be done.
  watchUncaught(proc, { flush: deps.flush, exit: () => proc.exit(EXIT.FAILED) })

  try {
    deps.loadEnvFiles()
    await loadFromInfisical(
      proc.env,
      deps.fetch,
      (line) => {
        deps.log.info(line)
      },
      REMINDER_INFISICAL_NAMES
    )
    startSentry(proc.env, deps.sentry)

    const config = readReminderConfig(proc.env)
    const db = deps.createDatabase({
      connectionString: config.databaseUrl,
      max: 1,
      applicationName: APPLICATION_NAME,
      onPoolError: deps.report
    })

    try {
      return await remind(db, deps.createSender(config.mail), config, deps)
    } finally {
      await db.destroy()
    }
  } catch (error) {
    deps.log.error(`Domain reminders: ${describeBootFailure(error, 'the run failed')}`)
    deps.sentry.captureException(error)

    return EXIT.FAILED
  } finally {
    await deps.flush(FLUSH_TIMEOUT_MS)
  }
}
