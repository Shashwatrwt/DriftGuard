import { defineConfig } from 'vitest/config';

// Needs a Docker daemon. Reuses the M1 database harness (one Postgres 17 container, roles bootstrapped, migrated
// template, in-process random passwords) instead of duplicating it.
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    globalSetup: ['../db/test/harness/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // The limiter's memory store and BA's schema-check registry are process-global; one file at a time per fork.
    fileParallelism: false,
  },
});
