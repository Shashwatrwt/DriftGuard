import { defineConfig } from 'vitest/config';

// Docker-free. The drift test shells out to the `auth` CLI (no database connection is opened).
export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
