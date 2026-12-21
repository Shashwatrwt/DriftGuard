import { defineConfig } from 'vitest/config';

// Docker-free: stub or lazy-pool handlers only.
export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
    testTimeout: 30_000,
  },
});
