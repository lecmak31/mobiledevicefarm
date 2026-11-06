import { defineConfig } from 'vitest/config';

/**
 * E2E tests run against a RUNNING farm, not dummies.
 *
 * That's why they're a separate package and not part of `pnpm test`: without the
 * services up, each would fail for a reason unrelated to the code.
 * Run: `pnpm e2e` with the farm up (`ops/farm.sh start`).
 */
export default defineConfig({
  test: {
    include: ['scenariusze/**/*.test.ts'],
    // Scenarios share one DB and one data set — parallelism would make one
    // file's cleanup break another.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
