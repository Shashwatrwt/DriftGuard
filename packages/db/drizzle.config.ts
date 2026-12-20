import { defineConfig } from 'drizzle-kit';

// `generate` and `check` read files only; no database connection is made.
export default defineConfig({
  dialect: 'postgresql',
  // The auth tables are not in the tenant barrel (src/schema/index.ts); drizzle-kit reads them directly.
  schema: ['./src/schema/index.ts', './src/schema/auth.ts'],
  out: './drizzle',
  strict: true,
  verbose: true,
});
