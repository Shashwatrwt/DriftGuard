import { defineConfig } from 'vitest/config';

// Needs a Docker daemon. Reuses the db package's harness (one Postgres 17 container, roles bootstrapped, migrated
// template, in-process random passwords).
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    globalSetup: ['../../packages/db/test/harness/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // Better Auth's limiter memory store is process-global; one file at a time per fork.
    fileParallelism: false,
  },
});
