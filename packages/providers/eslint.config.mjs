import base from '@driftguard/eslint-config';

const NO_NETWORK =
  'The provider layer has no network of its own (docs/adr/0020): a live adapter is a separate slice, and ' +
  'this package must never be able to reach a live LLM from a test. No fetch, sockets, HTTP clients or child processes.';
const NO_SDK =
  'No AI SDK in this slice (docs/adr/0020). The live adapter arrives in M3b-2, in its own module.';
const DIRECTION =
  'Dependency direction is providers -> core only (docs/adr/0020). No database, ORM, auth, stats or Better Auth.';
const DETERMINISM =
  'Clocks and randomness are injected (docs/adr/0020): use the Clock passed in, or src/clock.ts. ' +
  'Replay must be byte-identical, so shipped source never reads the time or a random source directly.';

const forbiddenModules = [
  'http',
  'node:http',
  'https',
  'node:https',
  'http2',
  'node:http2',
  'net',
  'node:net',
  'tls',
  'node:tls',
  'dns',
  'node:dns',
  'dgram',
  'node:dgram',
  'child_process',
  'node:child_process',
  'worker_threads',
  'node:worker_threads',
  'undici',
].map((name) => ({ name, message: NO_NETWORK }));

const forbiddenPackages = [
  { name: 'ai', message: NO_SDK },
  { name: 'pg', message: DIRECTION },
  { name: 'drizzle-orm', message: DIRECTION },
  { name: 'better-auth', message: DIRECTION },
  { name: 'auth', message: DIRECTION },
  { name: '@driftguard/db', message: DIRECTION },
  { name: '@driftguard/auth', message: DIRECTION },
  { name: '@driftguard/stats', message: DIRECTION },
];

// esquery regexes cannot contain a literal slash; `.` stands for it.
const FORBIDDEN_DYNAMIC =
  '^(ai|@ai-sdk.*|pg|pg-.*|drizzle-orm.*|better-auth.*|@better-auth.*|auth|undici|(node:)?(http|https|http2|net|tls|dns|dgram|child_process|worker_threads)|@driftguard.(db|auth|stats).*)$';

export default [
  ...base,
  {
    // Shipped source only. Tests may use files, pino, clocks and so on.
    files: ['src/**/*.ts'],
    ignores: ['src/**/*.test.ts'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: DETERMINISM },
        { object: 'globalThis', property: 'fetch', message: NO_NETWORK },
        { object: 'globalThis', property: 'WebSocket', message: NO_NETWORK },
        { object: 'crypto', property: 'randomUUID', message: DETERMINISM },
        { object: 'crypto', property: 'randomBytes', message: DETERMINISM },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: NO_NETWORK },
        { name: 'WebSocket', message: NO_NETWORK },
        { name: 'XMLHttpRequest', message: NO_NETWORK },
        { name: 'EventSource', message: NO_NETWORK },
        { name: 'Date', message: DETERMINISM },
        { name: 'performance', message: DETERMINISM },
        { name: 'process', message: DETERMINISM },
      ],
      // Re-states the app boundary of the base config (it is replaced, not merged) and adds the network, the
      // AI SDK and the direction rule.
      'no-restricted-imports': [
        'error',
        {
          paths: [...forbiddenModules, ...forbiddenPackages],
          patterns: [
            { group: ['pg-*', 'pg/*', 'drizzle-orm/*', '@driftguard/db/*'], message: DIRECTION },
            { group: ['better-auth/*', '@better-auth/*'], message: DIRECTION },
            { group: ['@ai-sdk/*', 'ai/*'], message: NO_SDK },
            { group: ['@driftguard/auth/*', '@driftguard/stats/*'], message: DIRECTION },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: `ImportExpression[source.value=/${FORBIDDEN_DYNAMIC}/]`,
          message: DIRECTION,
        },
        {
          selector: `CallExpression[callee.name='require'][arguments.0.value=/${FORBIDDEN_DYNAMIC}/]`,
          message: DIRECTION,
        },
      ],
    },
  },
  {
    // The one place that may read the real clock. Everything else receives a Clock.
    files: ['src/clock.ts'],
    rules: { 'no-restricted-globals': 'off' },
  },
];
