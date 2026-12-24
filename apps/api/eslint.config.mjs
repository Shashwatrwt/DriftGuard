import base from '@driftguard/eslint-config';
import { appBoundary } from '@driftguard/eslint-config/boundaries';

// apps/api keeps the strict app boundary everywhere, tests included: no `pg`, no ORM, no Better Auth, no deep
// @driftguard/db imports. Tests reach the database only through the db test harness (relative import).
//
// N12 (M2 spec §4.1, §8, ADR 0017): in `src`, routes are mounted only by `registerRoutes`, and `withTenant` is never
// named. FLAT-CONFIG TRAP: a later config object that sets `no-restricted-syntax` REPLACES the options of the earlier
// one, so the base boundary selectors (dynamic import('pg'), require, Better Auth) are re-listed here, taken from
// `appBoundary` itself. `test/unit/n12-lint.test.ts` resolves the real merged config and proves they all still fire.
const [, ...baseSelectors] = appBoundary.rules['no-restricted-syntax'];

const N12_MOUNT =
  'N12: routes are mounted only by registerRoutes (src/http/define-route.ts), from the ROUTES table.';
const N12_TENANT =
  'N12: apps/api reaches tenant data only through withMember and createOrgWithOwner; withTenant is not available here.';

const MOUNT_METHODS = 'get|post|put|patch|delete|all|head|options|use|route';
const mountSelectors = [
  {
    selector: `CallExpression[callee.type='MemberExpression'][callee.object.name=/^(app|router|server|api)$/][callee.property.name=/^(${MOUNT_METHODS})$/]`,
    message: N12_MOUNT,
  },
  {
    selector: "MemberExpression[object.name='express'][property.name='Router']",
    message: N12_MOUNT,
  },
  { selector: "ImportSpecifier[imported.name='Router']", message: N12_MOUNT },
  { selector: "CallExpression[callee.name='Router']", message: N12_MOUNT },
];

const withTenantSelectors = [
  { selector: "MemberExpression[property.name='withTenant']", message: N12_TENANT },
  { selector: "MemberExpression[computed=true][property.value='withTenant']", message: N12_TENANT },
  { selector: "ObjectPattern > Property[key.name='withTenant']", message: N12_TENANT },
  { selector: "ImportSpecifier[imported.name='withTenant']", message: N12_TENANT },
];

export default [
  ...base,
  {
    // Everything in src: no mounting, no withTenant.
    files: ['src/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...baseSelectors,
        ...mountSelectors,
        ...withTenantSelectors,
      ],
    },
  },
  {
    // The two files that build the app may mount; they still never reach withTenant.
    files: ['src/app.ts', 'src/http/define-route.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...baseSelectors, ...withTenantSelectors],
    },
  },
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
