import { readFileSync } from 'node:fs';

import { describe, expect, expectTypeOf, it } from 'vitest';

import * as api from '../../src/index.js';
import type { Database, TenantRepos } from '../../src/index.js';

/** No raw DB handle is exported (spec §6, M1b checklist). Guards the package surface. */
describe('@driftguard/db public surface', () => {
  it('exports exactly the allow-listed runtime names (adding one is a deliberate edit here)', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'ConflictError',
        'ConstraintViolationError',
        'EmptyManifestError',
        'IdempotencyConflictError',
        'IllegalTransitionError',
        'ManifestInvariantError',
        'NotFoundError',
        'ProjectMismatchError',
        'RepoError',
        'ValidationError',
        'createDatabase',
      ].sort(),
    );
  });

  it('does not export the audit (it needs the owner role; apps must never hold one)', () => {
    expect(Object.keys(api).filter((k) => /audit/i.test(k))).toEqual([]);
  });

  it('exposes only "." through package.json exports (no deep imports of schema or client)', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as {
      exports: Record<string, unknown>;
    };
    expect(Object.keys(pkg.exports)).toEqual(['.']);
  });

  it('types: Database offers withTenant and close only; repositories offer no raw handle', () => {
    expectTypeOf<keyof Database>().toEqualTypeOf<'withTenant' | 'close'>();
    type Handles =
      'execute' | 'query' | 'transaction' | 'select' | 'insert' | '$client' | 'db' | 'tx' | 'pool';
    expectTypeOf<Extract<keyof TenantRepos[keyof TenantRepos], Handles>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof TenantRepos, Handles>>().toEqualTypeOf<never>();
  });
});
