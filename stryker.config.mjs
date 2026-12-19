import { availableParallelism } from 'node:os'
import process from 'node:process'

// Every worker is a process with connections of its own to one database, and the app role may hold only so many: the limit is
// `CONNECTION LIMIT` of `qpanel_<env>_app` in qpanel-db-setup's `sql/bootstrap.sql`, shared by every suite on that database: 40.
// On CI the database belongs to the job, and gates.yml raises the role's limit and the server's `max_connections` to what the
// cores of the runner need (8 connections a worker and 8 spare), then hands the figure to this file. Nothing else raises it.
const RAISED_ROLE_CONNECTION_LIMIT = Number.parseInt(process.env.MUTATION_ROLE_CONNECTION_LIMIT ?? '', 10)
const APP_ROLE_CONNECTION_LIMIT = RAISED_ROLE_CONNECTION_LIMIT > 0 ? RAISED_ROLE_CONNECTION_LIMIT : 40
// The most one worker can hold at once (it runs one test file, one test, at a time): the pool of the test file (2,
// `openTestDatabase`), an advisory lock (1: the admin lock or the statistics lock) and the pool of the live service
// (5, DATABASE_POOL_SIZE).
const CONNECTIONS_PER_WORKER = 2 + 1 + 5
// Left free. A workstation's `qpanel_test` is shared with the other repositories' suites, and 16 is two of them at their
// worst. On CI the database belongs to the job: the spare is for the sessions of killed workers the server still holds.
const SPARE_CONNECTIONS = process.env.CI ? 8 : 16
// 3 on a workstation, 4 on CI that did not raise the limit, one a core on CI that did (gates.yml).
const WORKERS_THE_DATABASE_ADMITS = Math.floor((APP_ROLE_CONNECTION_LIMIT - SPARE_CONNECTIONS) / CONNECTIONS_PER_WORKER)
// The cores to leave alone, so a workstation stays usable. A CI runner is dedicated to the job.
const SPARE_CORES = process.env.CI ? 0 : 4

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  vitest: {
    configFile: 'vitest.mutation.config.mts'
  },
  coverageAnalysis: 'perTest',
  // `json` is what scripts/mutation-infra-check.mjs reads, straight after the run (`yarn test:mutation`).
  reporters: ['clear-text', 'progress', 'html', 'json'],
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  /**
   * As many workers as the database admits (the arithmetic above), and no more than there are cores to give them.
   *
   * ⚠️ "It still scored 100" is **not** a measure of a good concurrency, and must not justify the next change. A test that
   * fails because the server refused its connection, or cancelled its wait, is recorded as a *killed* mutant: overload
   * inflates the score, so 100 at any concurrency is consistent with a gate that has quietly stopped checking. With 8 workers
   * a run of this repo recorded kills that were cancelled lock waits, and one run per core of the public authorization service
   * made a third of its kills so. scripts/mutation-infra-check.mjs fails the gate on such a reason; raising this limit means
   * redoing the arithmetic, not trying whether the score still reads 100.
   *
   * The integration tests of every worker share one database and one Redis user. They are safe side by side because each file
   * has a Redis prefix of its own, and the ones that need the `admin` row, or global figures, hold an advisory lock
   * (test/support/db.mts), so workers queue for it instead of corrupting each other's rows.
   */
  concurrency: Math.max(1, Math.min(WORKERS_THE_DATABASE_ADMITS, availableParallelism() - SPARE_CORES)),
  // Above the 100 s a test may wait for an advisory lock: a shorter limit would end such a wait as a *timed out* mutant, which
  // counts as detected and says nothing, instead of as the lock's own failure, which the infrastructure check reports.
  timeoutMS: 120000,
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
    /*
     * scripts/ is not listed: `mutate` names what the service ships. The gate's own tooling (coverage-audit.mjs,
     * mutation-infra*.mjs) runs around this run, not in it; mutation-infra.mjs is held to 100% coverage in
     * vitest.config.mts and test/unit/mutationInfra.test.mts pins every message it knows and every way it fails.
     */
  ]
}
