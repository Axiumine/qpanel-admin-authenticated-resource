import { describeBootFailure } from './boot.mts'
import { readConfig } from './config.mts'
import type { OpenDatastores } from './datastores.mts'
import { type RunningServer, startServer } from './server.mts'

/**
 * Reads the configuration and starts the service, or says in one fixed line why it cannot. Returns the running server,
 * or `undefined` after printing the failure (the caller sets the exit code).
 */
export async function main(
  env: NodeJS.ProcessEnv,
  open: OpenDatastores,
  log: { info(line: string): void; error(line: string): void }
): Promise<RunningServer | undefined> {
  try {
    const running = await startServer(readConfig(env), open)

    log.info(`qpanel-admin-authenticated-resource listening on port ${running.port}`)

    return running
  } catch (error) {
    log.error(describeBootFailure(error))

    return undefined
  }
}
