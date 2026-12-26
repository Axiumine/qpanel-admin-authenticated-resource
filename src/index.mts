// The process entry: wiring only. Everything it calls is tested, and the wiring has a test of its own
// (test/unit/index.test.mts).
import * as Sentry from '@sentry/node'

import { describeBootFailure } from './boot.mts'
import { openDatastores } from './datastores.mts'
import { loadEnvFiles } from './env.mts'
import { exitAfterFlush, type ExitDeps, FLUSH_TIMEOUT_MS, startSentry, watchUncaught } from './errors/sentry.mts'
import { loadFromInfisical } from './infisical.mts'
import { main } from './main.mts'

const processExit: ExitDeps = { flush: Sentry.flush, exit: (code) => process.exit(code) }

// Before anything that can fail: what nothing catches ends the process the same way, with Sentry on or off.
watchUncaught(process, processExit)
loadEnvFiles()
// Then Infisical, when its settings are there: it fills what is still unset. A load that fails ends the process here.
await loadFromInfisical(process.env, fetch, (line) => {
  console.info(line)
}).catch((error: unknown) => {
  console.error(describeBootFailure(error))
  return exitAfterFlush(1, processExit)
})
// Right after both, where `DSN` may come from, and before anything that can fail on its own.
startSentry(process.env, Sentry)

const running = await main(process.env, openDatastores, console)

if (running === undefined) {
  process.exitCode = 1
  await Sentry.flush(FLUSH_TIMEOUT_MS)
} else {
  const shutdown = (): void => {
    void running.stop().then(() => exitAfterFlush(0, processExit))
  }

  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}
