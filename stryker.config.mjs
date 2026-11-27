import { availableParallelism } from 'node:os'
import process from 'node:process'

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  vitest: {
    configFile: 'vitest.mutation.config.mts'
  },
  coverageAnalysis: 'perTest',
  reporters: ['clear-text', 'progress', 'html'],
  /**
   * One worker per core, minus four on a workstation so the desktop stays usable, and never more than eight there.
   *
   * ⚠️ "It still scored 100" is **not** a measure of a good concurrency, and must not justify the next change. A
   * starved worker misses a deadline, its test fails, and Stryker records the mutant as *killed*: overload inflates
   * the score, so 100 at any concurrency is consistent with a gate that has quietly stopped checking. What to compare
   * when touching this is the set of non-killed mutants, where load surfaces first.
   *
   * Every worker runs the integration tests too, and each opens its own connection to the Redis cluster and to
   * PostgreSQL: the figure also bounds how many connections one mutation run holds on the owner's servers.
   *
   * On CI, one worker per core and no spare: the runner is dedicated to the job.
   */
  concurrency: process.env.CI ? availableParallelism() : Math.max(1, Math.min(8, availableParallelism() - 4)),
  timeoutMS: 60000,
  // ⚠️ Never lower `break`. A surviving mutant in the auth boundary is an untested way into the vault.
  thresholds: { high: 100, low: 100, break: 100 },
  /**
   * Scan and coverage output, copied into the sandbox for no reason. Stryker's always-ignored list covers only
   * `node_modules`, `.git`, `/reports`, `*.tsbuildinfo`, `/stryker.log` and `.stryker-tmp`; `ignorePatterns` itself
   * defaults to empty. `.qodana/` alone is tens of megabytes, and `disableTypeChecks` descends into dotted directories,
   * so a parse error in Qodana's own HTML report would be logged on every run. The env files hold the credentials of
   * the test datastores: keeping them out of the sandbox keeps them out of one more place (the tests find them again
   * by walking up from the sandbox to the workspace, test/support/env.mts).
   */
  ignorePatterns: ['.qodana', 'coverage', '.env', '.env.*'],
  mutate: [
    'src/**/*.mts',
    /*
     * src/index.mts is the process entry: it loads the env files, reads the config, starts the server and installs the
     * signal handlers. Everything it decides lives in src/boot.mts and src/server.mts, which ARE mutated. Killing a
     * mutant in the entry would take a test that spawns the process only to assert on its exit code. vitest.config.mts
     * leaves it out of coverage for the same reason.
     */
    '!src/index.mts'
  ]
}
