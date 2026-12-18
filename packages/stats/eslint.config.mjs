import base from '@driftguard/eslint-config';

const DETERMINISM =
  'The statistics engine is pure and deterministic (spec docs/STATS_SPEC.md §8): no randomness source, no clock, ' +
  'no environment, no I/O. Seeds come from the input hash only.';

const forbiddenModules = [
  'fs',
  'node:fs',
  'fs/promises',
  'node:fs/promises',
  'net',
  'node:net',
  'http',
  'node:http',
  'https',
  'node:https',
  'child_process',
  'node:child_process',
  'worker_threads',
  'node:worker_threads',
  'os',
  'node:os',
  'perf_hooks',
  'node:perf_hooks',
].map((name) => ({ name, message: DETERMINISM }));

export default [
  ...base,
  {
    // Shipped source only. Tests and the simulation harness may use clocks, files and worker threads.
    files: ['src/**/*.ts'],
    ignores: ['src/**/*.test.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: DETERMINISM },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'Date', message: DETERMINISM },
        { name: 'process', message: DETERMINISM },
        { name: 'performance', message: DETERMINISM },
      ],
      // Re-states the app boundary of the base config (pg / drizzle-orm / deep @driftguard/db imports) and adds I/O.
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'pg', message: DETERMINISM },
            { name: 'drizzle-orm', message: DETERMINISM },
            ...forbiddenModules,
          ],
          patterns: [
            { group: ['pg-*', 'pg/*', 'drizzle-orm/*', '@driftguard/db/*'], message: DETERMINISM },
          ],
        },
      ],
    },
  },
];
