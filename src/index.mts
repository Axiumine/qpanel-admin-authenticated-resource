// The process entry: wiring only, and exempt from coverage and mutation (coverage-exempt.txt). Everything it calls is tested.
import * as Sentry from '@sentry/node'

import { openDatastores } from './datastores.mts'
import { loadEnvFiles } from './env.mts'
import { exitAfterFlush, FLUSH_TIMEOUT_MS, startSentry } from './errors/sentry.mts'
import { main } from './main.mts'

loadEnvFiles()
// Right after the env files, where `DSN` may come from, and before anything that can fail on its own.
startSentry(process.env, Sentry)

const running = await main(process.env, openDatastores, console)

if (running === undefined) {
  process.exitCode = 1
  await Sentry.flush(FLUSH_TIMEOUT_MS)
} else {
  const exit = (code: number): void => process.exit(code)
  const shutdown = (): void => {
    void running.stop().then(() => exitAfterFlush(0, { flush: Sentry.flush, exit }))
  }

  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}
