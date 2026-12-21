import base from '@driftguard/eslint-config';
import { authBoundary } from '@driftguard/eslint-config/boundaries';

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
    // packages/auth owns the identity pool and Better Auth: the app boundary is replaced by authBoundary.
    files: ['**/*.{ts,mjs}'],
    ...authBoundary,
  },
  {
    // Unit tests: no Docker, no database driver. (drizzle-orm/pg-core is pure schema inspection and allowed.)
    files: ['test/unit/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [...testcontainers, ...dbDrivers],
          patterns: [
            {
              group: [
                'pg-*',
                '@driftguard/db/*',
                '!@driftguard/db/auth-schema',
                '!drizzle-orm/pg-core',
              ],
              message: 'Only @driftguard/db/auth-schema may be imported from @driftguard/db.',
            },
          ],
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
        {
          paths: testcontainers,
          patterns: [
            {
              group: [
                'pg-*',
                '@driftguard/db/*',
                '!@driftguard/db/auth-schema',
                '!drizzle-orm/pg-core',
              ],
              message: 'Only @driftguard/db/auth-schema may be imported from @driftguard/db.',
            },
          ],
        },
      ],
    },
  },
];
