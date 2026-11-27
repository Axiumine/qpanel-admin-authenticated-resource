// The process entry: wiring only, and exempt from coverage and mutation (coverage-exempt.txt). Everything it calls is tested.
import { openDatastores } from './datastores.mts'
import { loadEnvFiles } from './env.mts'
import { main } from './main.mts'

loadEnvFiles()

const running = await main(process.env, openDatastores, console)

if (running === undefined) {
  process.exitCode = 1
} else {
  const shutdown = (): void => {
    void running.stop().then(() => process.exit(0))
  }

  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}
