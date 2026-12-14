import { defineConfig } from 'drizzle-kit';

// `generate` and `check` read files only; no database connection is made.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
});
