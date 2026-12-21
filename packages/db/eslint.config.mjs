import base from '@driftguard/eslint-config';
import { dbBoundary, sqlGuard } from '@driftguard/eslint-config/boundaries';

// Only packages/auth may import Better Auth (M2 spec §9, M2a-2). Every block below that replaces
// `no-restricted-imports` must repeat this, because a later block's rule value replaces the earlier one.
const betterAuthMessage = 'Only packages/auth may import Better Auth.';
const betterAuthPaths = [
  { name: 'better-auth', message: betterAuthMessage },
  { name: 'auth', message: betterAuthMessage },
];
const betterAuthPatterns = [
  { group: ['better-auth/*', '@better-auth/*'], message: betterAuthMessage },
];

const dbDrivers = [
  { name: 'pg', message: 'Unit tests must not touch a database (Docker-free test:unit).' },
  { name: 'drizzle-orm', message: 'Unit tests must not touch a database.' },
];
const testcontainers = [
  { name: 'testcontainers', message: 'Only test/harness and test/integration may use Docker.' },
  {
    name: '@testcontainers/postgresql',
    message: 'Only test/harness and test/integration may use Docker.',
  },
];

export default [
  ...base,
  {
    // packages/db IS the database layer: the app boundary (no pg / drizzle-orm) does not apply to it,
    // but Better Auth is still refused.
    files: ['**/*.{ts,mjs}'],
    ...dbBoundary,
  },
  {
    // No session-level SQL state anywhere in shipped source; set_config only in the tenant module.
    files: ['src/**/*.ts'],
    ...sqlGuard({ allowSetConfig: false }),
  },
  { files: ['src/tenant/with-tenant.ts'], ...sqlGuard({ allowSetConfig: true }) },
  {
    // Unit tests: no Docker, no database driver, no ORM.
    files: ['test/unit/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...testcontainers, ...dbDrivers, ...betterAuthPaths],
          patterns: [{ group: ['drizzle-orm/*'] }, ...betterAuthPatterns],
        },
      ],
    },
  },
  {
    // Shipped source may use the driver but never Testcontainers.
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [...testcontainers, ...betterAuthPaths], patterns: betterAuthPatterns },
      ],
    },
  },
];
