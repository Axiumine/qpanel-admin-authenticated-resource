import { captureException } from '@sentry/node'

import { describeBootFailure } from './boot.mts'
import { readConfig } from './config.mts'
import type { OpenDatastores } from './datastores.mts'
import type { ErrorReporter } from './errors/report.mts'
import { type RunningServer, startServer } from './server.mts'

/** What `main` says when mail is not set up: the names of the variables, never a value. */
export const MAIL_NOT_SET_UP =
  'Mail is not set up (SOCKETLABS_SERVER_ID, SOCKETLABS_SERVER_APIKEY and EMAIL_FROM must all be set): requestEmailChange answers MAIL_UNAVAILABLE.'

/**
 * Reads the configuration and starts the service, or says in one fixed line why it cannot. Returns the running server,
 * or `undefined` after printing the failure and handing it to `capture` (Sentry; the caller sets the exit code).
 */
export async function main(
  env: NodeJS.ProcessEnv,
  open: OpenDatastores,
  log: { info(line: string): void; error(line: string): void },
  capture: ErrorReporter = captureException
): Promise<RunningServer | undefined> {
  try {
    const config = readConfig(env)

    if (config.mail === undefined) log.info(MAIL_NOT_SET_UP)

    const running = await startServer(config, open)

    log.info(`qpanel-admin-authenticated-resource listening on port ${running.port}`)
    // For the operator, beside `master-key status` of qpanel-db-setup: a ring is read once, so a new version needs a restart.
    log.info(`Master key versions loaded: ${running.keyVersions.loaded.join(', ')} (current ${running.keyVersions.current})`)

    return running
  } catch (error) {
    log.error(describeBootFailure(error))
    capture(error)

    return undefined
  }
}
