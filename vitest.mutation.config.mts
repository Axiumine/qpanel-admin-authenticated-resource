import './test/support/gateEnv.mts'

import { defineConfig } from 'vitest/config'

// The config Stryker runs the suite under: both test folders of vitest.config.mts, with no coverage block and no
// `projects`. Stryker drives its own per-test coverage instrumentation and would fight a v8 provider configured
// underneath it, and the `thresholds: { 100: true }` gate would fail the dry run the moment a mutant made a line
// unreachable, turning "this mutant survived" into "the whole run is red", which is not the question being asked.
//
// ⚠️ test/property/ is left out on purpose: its inputs are random, and chance must not decide which mutants die.
//
// ⚠️ Keep the rest of `include`, the timeouts and `setupFiles` identical to vitest.config.mts. The integration tests open their
// own cluster connection and a unique key prefix per test file, so a killed mutant leaves only garbage nobody reads
// (every key written has a TTL, and the Keygrip record a test seeds is deleted by the test that wrote it).
export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.mts', 'test/integration/**/*.test.mts'],
    setupFiles: ['./vitest.testNames.mts'],
    // One file at a time, as in vitest.config.mts: the connections one worker holds are counted that way (stryker.config.mjs).
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 30000
  }
})
