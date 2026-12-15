import base from '@driftguard/eslint-config';
import { sqlGuard } from '@driftguard/eslint-config/boundaries';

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
    // packages/db IS the database layer: the app boundary (no pg / drizzle-orm) does not apply to it.
    files: ['**/*.{ts,mjs}'],
    rules: { 'no-restricted-imports': 'off', 'no-restricted-syntax': 'off' },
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
        { paths: [...testcontainers, ...dbDrivers], patterns: ['drizzle-orm/*'] },
      ],
    },
  },
  {
    // Shipped source may use the driver but never Testcontainers.
    files: ['src/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: testcontainers }] },
  },
];
