import base from '@driftguard/eslint-config';

// apps/api keeps the strict app boundary everywhere, tests included: no `pg`, no ORM, no Better Auth, no deep
// @driftguard/db imports. Tests reach the database only through the db test harness (relative import).
export default [
  ...base,
  {
    // Unit tests run without Docker.
    files: ['test/unit/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'testcontainers', message: 'Only test/integration may use Docker.' },
            {
              name: '@testcontainers/postgresql',
              message: 'Only test/integration may use Docker.',
            },
            { name: 'pg', message: 'apps/api never imports the driver.' },
            { name: 'drizzle-orm', message: 'apps/api never imports the ORM.' },
            { name: 'better-auth', message: 'Only packages/auth imports Better Auth.' },
          ],
        },
      ],
    },
  },
];
