import { defineConfig } from 'vitest/config';

// Needs a Docker daemon: global setup starts one Postgres 17 container (Testcontainers).
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    globalSetup: ['test/harness/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
