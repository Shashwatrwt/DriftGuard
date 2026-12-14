import base from '@driftguard/eslint-config';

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
