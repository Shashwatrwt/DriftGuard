import { defineConfig } from 'vitest/config';

// Docker-free. ESLint (eslint.config.mjs) forbids testcontainers and DB drivers in test/unit.
export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
  },
});
