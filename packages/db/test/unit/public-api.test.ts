import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, expectTypeOf, it } from 'vitest';

import * as authSchema from '../../src/auth-schema.js';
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
        'ForbiddenError',
        'FreshSessionRequiredError',
        'IdempotencyConflictError',
        'IllegalTransitionError',
        'LastOwnerError',
        'ManifestInvariantError',
        'NotFoundError',
        'OrgBusyError',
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

  it('exposes only "." and "./auth-schema" through package.json exports (no deep imports of schema or client)', () => {
    const pkg = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as {
      exports: Record<string, unknown>;
    };
    expect(Object.keys(pkg.exports)).toEqual(['.', './auth-schema']);
    expect(pkg.exports['./auth-schema']).toEqual({
      types: './dist/auth-schema.d.ts',
      default: './dist/auth-schema.js',
    });
  });

  it('the package root exports no auth table (they are reachable only through the subpath)', () => {
    expect(Object.keys(api).filter((k) => /^auth/i.test(k))).toEqual([]);
    const index = readFileSync(new URL('../../src/index.ts', import.meta.url), 'utf8');
    const barrel = readFileSync(new URL('../../src/schema/index.ts', import.meta.url), 'utf8');
    for (const source of [index, barrel]) expect(source).not.toMatch(/auth/i);
  });

  it('the auth-schema subpath exports exactly the four Better Auth tables', () => {
    expect(Object.keys(authSchema).sort()).toEqual([
      'auth_accounts',
      'auth_sessions',
      'auth_users',
      'auth_verifications',
    ]);
  });

  it('no source file except src/auth-schema.ts imports schema/auth', () => {
    const root = fileURLToPath(new URL('../../src', import.meta.url));
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? files(join(dir, e.name))
          : e.name.endsWith('.ts')
            ? [join(dir, e.name)]
            : [],
      );
    const importers = files(root)
      .filter((f) =>
        /from\s+'(?:[^']*\/schema\/auth|\.\/auth)(?:\.js)?'/.test(readFileSync(f, 'utf8')),
      )
      .map((f) => relative(root, f));
    expect(importers).toEqual(['auth-schema.ts']);
  });

  it('does not export withTenantUser (M2b-2a): set_config stays confined to with-tenant.ts and the only door is withMember', () => {
    expect(Object.keys(api).filter((k) => /withTenant|withMember|tenantUser/i.test(k))).toEqual([]);
  });

  it('types: Database offers withTenant, withMember (M2b-2a), createOrgWithOwner (M2b-1) and close only; repositories offer no raw handle', () => {
    expectTypeOf<keyof Database>().toEqualTypeOf<
      'withTenant' | 'withMember' | 'createOrgWithOwner' | 'close'
    >();
    type Handles =
      'execute' | 'query' | 'transaction' | 'select' | 'insert' | '$client' | 'db' | 'tx' | 'pool';
    expectTypeOf<Extract<keyof TenantRepos[keyof TenantRepos], Handles>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof TenantRepos, Handles>>().toEqualTypeOf<never>();
  });
});
