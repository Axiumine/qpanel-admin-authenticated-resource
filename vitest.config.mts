import './test/support/gateEnv.mts'

import { defineConfig } from 'vitest/config'

// Two projects, one aggregated coverage report that must reach 100% on every metric:
//
//   unit         test/unit/: no datastore. Redis and PostgreSQL are small fakes, so the whole Koa + Apollo stack runs
//                (the app listens on an ephemeral port and the tests call it with `fetch`).
//   integration  test/integration/: the real server, started the way `src/index.mts` starts it, against the LAN
//                datastores (the `qpanel_test` database as `qpanel_test_app`, the Redis cluster as `qpanel_dev` under
//                `qpanel_dev:test:<run id>:`; in CI throwaway containers). Sessions are written with qpanel-common's own
//                helpers. Nothing here ever touches the `admin` row.
//
// test/property/ belongs to `unit`: fast-check properties of the pure helpers, with random inputs and no datastore. Its files end
// in `.ts`, not `.mts`, and import `fc from 'fast-check'`: OpenSSF Scorecard's Fuzzing check looks for no other shape.
//
// testTimeout / hookTimeout: 30000. Every integration hook opens a cluster connection, which is network I/O.
//
// ⚠️ Coverage is gated at 100% on all four metrics. Never lower it: a commit that needs a lower threshold needs a
// test instead. vitest.mutation.config.mts is the same two folders without the coverage block, for Stryker.
export default defineConfig({
  test: {
    // `vitest.testNames.mts` caps how long a test's name may be: the mutation gate selects tests by name, and past a
    // size it cannot. See the file.
    setupFiles: ['./vitest.testNames.mts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    coverage: {
      provider: 'v8',
      /*
       * ⚠️ `include` is what makes the gate below mean anything. With no `include`, the v8 provider reports only the
       * files a test imported: a source file no suite loads is ABSENT from the report instead of listed at 0%, and
       * `thresholds` reads 100% over a set that quietly excludes it. A non-null `include` force-lists every file at 0%
       * until it has a test. (`coverage.all` is gone since vitest 4.) scripts/coverage-audit.mjs, which runs after
       * vitest in `yarn test:cov`, proves the list is complete.
       */
      // The two scripts are the mutation gate's infrastructure check: a gate that is wrong is silent, so it is covered too.
      include: ['src/**/*.mts', 'scripts/mutation-infra.mjs', 'scripts/mutation-infra-check.mjs'],
      /*
       * src/index.mts is the process entry: it loads the env files, reads the config, starts the server and installs
       * the signal handlers. Everything it decides lives in src/main.mts, src/boot.mts and src/server.mts, which ARE covered. Named
       * file by file, never as a glob, so the next file added under src/ cannot be exempted by accident.
       * coverage-exempt.txt names it too, and the audit fails when the two lists disagree.
       */
      // scripts/mutation-infra-check.mjs is the same kind of wiring (a process exit code), run as a process by its test.
      exclude: ['src/index.mts', 'scripts/mutation-infra-check.mjs'],
      reporter: ['text', 'text-summary', 'html', 'lcov'],
      thresholds: { 100: true }
    },
    projects: [
      { extends: true, test: { name: 'unit', include: ['test/unit/**/*.test.mts', 'test/property/**/*.property.test.ts'] } },
      // ⚠️ One integration file at a time. Each starts the service (a pool of 5) next to its own pool and, some of them, a lock:
      // with every file at once one run of this suite held 37 of the app role's 40 connections, which fails whatever else runs
      // on `qpanel_test`, and a mutation run counts such a failure as a kill. One at a time it holds 8 at most.
      { extends: true, test: { name: 'integration', include: ['test/integration/**/*.test.mts'], fileParallelism: false } }
    ]
  }
})
