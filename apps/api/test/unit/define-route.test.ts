import { PERMISSIONS } from '@driftguard/core';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import {
  buildRouteTable,
  defineRoute,
  infra,
  infraNameOf,
  routeDefOf,
} from '../../src/http/define-route.js';
import type { ApiDatabase, RouteDef } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';

/**
 * Definition-time rules (spec §4.1 step 3, I2, I5, amendments 3 and 4). 2b-1 ships no write route, so every rule that
 * only a write route can break is tested with a fake definition: the rule must exist before the first such route does.
 * `bad()` bypasses the compiler on purpose: the runtime check is the second line of defence behind the types.
 */

const run = (): Promise<{ status: number; body: unknown }> =>
  Promise.resolve({ status: 200, body: {} });
const strict = z.strictObject({ name: z.string() });

const bad = (input: object): unknown => defineRoute(input as never);
const without = (input: object, key: string): object =>
  Object.fromEntries(Object.entries(input).filter(([name]) => name !== key));

const selfGet = { method: 'GET', path: '/api/me', scope: 'self', action: 'me:read', run } as const;
const selfPost = {
  method: 'POST',
  path: '/api/orgs',
  scope: 'self',
  action: 'org:create',
  body: strict,
  audit: 'org.created',
  run,
} as const;
const orgGet = {
  method: 'GET',
  path: '/api/orgs/:orgId',
  scope: 'org',
  action: 'org:read',
  run,
} as const;
const orgPost = {
  method: 'POST',
  path: '/api/orgs/:orgId/projects',
  scope: 'org',
  action: 'project:create',
  body: strict,
  audit: 'org.created',
  run,
} as const;

describe('defineRoute: positive controls (valid declarations define)', () => {
  it.each([
    ['self GET', selfGet],
    ['self POST with strict body and audit', selfPost],
    ['org GET', orgGet],
    ['org POST with strict body and audit', orgPost],
    [
      'org GET with a declared child parameter',
      {
        ...orgGet,
        path: '/api/orgs/:orgId/projects/:projectId',
        action: 'project:read',
        params: { projectId: 'project' },
      },
    ],
  ])('%s', (_name, input) => {
    expect(() => bad(input)).not.toThrow();
  });

  it('returns a frozen, type-erased declaration', () => {
    const def = defineRoute(orgPost);
    expect(Object.isFrozen(def)).toBe(true);
    expect(def).toMatchObject({
      method: 'POST',
      scope: 'org',
      action: 'project:create',
      audit: 'org.created',
      hasBody: true,
    });
  });
});

describe('defineRoute: rejects bad declarations', () => {
  it.each([
    ['upper-case segment', { ...selfGet, path: '/api/Me' }],
    ['trailing slash', { ...selfGet, path: '/api/me/' }],
    ['outside /api', { ...selfGet, path: '/me' }],
    ['wildcard', { ...orgGet, path: '/api/orgs/:orgId/*' }],
    ['regex-ish segment', { ...orgGet, path: '/api/orgs/(:orgId)' }],
    ['optional parameter', { ...orgGet, path: '/api/orgs/:orgId?' }],
    ['query in the path', { ...selfGet, path: '/api/me?x=1' }],
  ])('path syntax: %s', (_name, input) => {
    expect(() => bad(input)).toThrow(/path must be/);
  });

  it('an unknown action (including a prototype key)', () => {
    expect(() => bad({ ...selfGet, action: 'nope:read' })).toThrow(/unknown action/);
    expect(() => bad({ ...selfGet, action: 'constructor' })).toThrow(/unknown action/);
  });

  it('I5: a GET must declare a :read action (a write action on a GET is refused)', () => {
    expect(() => bad({ ...orgGet, action: 'org:update' })).toThrow(/:read action/);
    expect(() => bad({ ...orgGet, action: 'project:create' })).toThrow(/:read action/);
  });

  it('a GET has no body and no audit action', () => {
    expect(() => bad({ ...selfGet, body: strict })).toThrow(/no body/);
    expect(() => bad({ ...selfGet, audit: 'org.created' })).toThrow(/no audit/);
  });

  it('amendment 4: EVERY non-GET declares an audit action, self scope included (no exceptions)', () => {
    expect(() => bad(without(selfPost, 'audit'))).toThrow(/audit action/);
    expect(() => bad(without(orgPost, 'audit'))).toThrow(/audit action/);
  });

  it('a non-GET needs a body schema', () => {
    expect(() => bad(without(selfPost, 'body'))).toThrow(/body schema/);
  });

  it('a method outside GET/POST/PATCH/DELETE', () => {
    expect(() => bad({ ...selfGet, method: 'PUT' })).toThrow(/unsupported method/);
  });

  it('an org route must live under /api/orgs/:orgId', () => {
    expect(() => bad({ ...orgGet, path: '/api/other/:orgId' })).toThrow(
      /begin \/api\/orgs\/:orgId/,
    );
    expect(() => bad({ ...orgGet, path: '/api/orgs/:id' })).toThrow(/begin \/api\/orgs\/:orgId/);
    expect(() => bad({ ...orgGet, path: '/api/orgs/:orgIdx' })).toThrow(
      /begin \/api\/orgs\/:orgId/,
    );
  });

  it('an org route needs an action some role holds (self actions have no roles)', () => {
    expect(() => bad({ ...orgGet, action: 'me:read' })).toThrow(/no role holds/);
  });

  it('a self route needs a self action and takes no path parameters', () => {
    expect(() => bad({ ...selfGet, action: 'org:read' })).toThrow(/self action/);
    expect(() => bad({ ...selfGet, path: '/api/users/:userId' })).toThrow(/no path parameters/);
  });

  it('every extra path parameter has a fixture kind, and every declared one is in the path', () => {
    const path = '/api/orgs/:orgId/projects/:projectId';
    expect(() => bad({ ...orgGet, path, action: 'project:read' })).toThrow(
      /:projectId has no fixture/,
    );
    expect(() => bad({ ...orgGet, action: 'org:read', params: { projectId: 'project' } })).toThrow(
      /not in the path/,
    );
    expect(() =>
      bad({
        ...orgGet,
        path,
        action: 'project:read',
        params: { projectId: 'project', orgId: 'project' },
      }),
    ).toThrow(/orgId is the path scope/);
  });

  it('a path parameter name may appear once', () => {
    expect(() => bad({ ...orgGet, path: '/api/orgs/:orgId/x/:orgId' })).toThrow(
      /duplicate path parameter/,
    );
  });
});

describe('defineRoute: body schemas must be strict at the top level (amendment 3)', () => {
  const withBody = (schema: unknown): object => ({ ...orgPost, body: schema });

  it.each([
    ['z.strictObject', z.strictObject({ name: z.string() })],
    ['z.object(...).strict()', z.object({ name: z.string() }).strict()],
    [
      'strict with several required fields (the unknown key is still reported)',
      z.strictObject({ a: z.string(), b: z.number() }),
    ],
    ['strict and empty', z.strictObject({})],
  ])('accepts %s', (_name, schema) => {
    expect(() => bad(withBody(schema))).not.toThrow();
  });

  it.each([
    ['z.object (strips unknown keys)', z.object({ name: z.string() })],
    ['z.object(...).loose()', z.object({ name: z.string() }).loose()],
    ['z.looseObject', z.looseObject({ name: z.string() })],
    ['a non-object schema', z.string()],
    ['an array schema', z.array(z.string())],
  ])('rejects %s', (_name, schema) => {
    expect(() => bad(withBody(schema))).toThrow(/strict object/);
  });

  it('LIMIT (documented, ADR 0017 "not established"): nested objects are NOT probed', () => {
    // A top-level strict object whose child silently strips unknown keys is accepted. This pins the limit so that
    // nobody reads the definition-time check as proof of nested strictness: each real body schema gets its own
    // unknown-key test, nested keys included (2b-3 / 2c).
    const nestedLoose = z.strictObject({ inner: z.object({ x: z.string() }) });
    expect(() => bad(withBody(nestedLoose))).not.toThrow();
    expect(nestedLoose.safeParse({ inner: { x: 'a', smuggled: 1 } }).success).toBe(true);
  });
});

describe('defineRoute: rateLimit and requireVerifiedEmail (self routes only)', () => {
  const policy = { max: 5, windowMs: 3_600_000 };

  it('a valid policy defines, and the declaration keeps a frozen copy of it', () => {
    const def = defineRoute({ ...selfPost, rateLimit: policy, requireVerifiedEmail: true });
    expect(def.rateLimit).toEqual(policy);
    expect(Object.isFrozen(def.rateLimit)).toBe(true);
    expect(def.rateLimit).not.toBe(policy);
    expect(def.requireVerifiedEmail).toBe(true);
  });

  it('a route that declares neither has no limit and no verified requirement', () => {
    expect(defineRoute(selfPost)).toMatchObject({
      rateLimit: undefined,
      requireVerifiedEmail: false,
    });
    expect(defineRoute(selfGet)).toMatchObject({
      rateLimit: undefined,
      requireVerifiedEmail: false,
    });
    expect(defineRoute(orgPost)).toMatchObject({
      rateLimit: undefined,
      requireVerifiedEmail: false,
    });
  });

  it.each([
    ['max 0', { max: 0, windowMs: 3_600_000 }],
    ['max negative', { max: -1, windowMs: 3_600_000 }],
    ['max fractional', { max: 1.5, windowMs: 3_600_000 }],
    ['max NaN', { max: Number.NaN, windowMs: 3_600_000 }],
    ['max beyond the safe integers', { max: 2 ** 60, windowMs: 3_600_000 }],
  ])('rejects %s', (_name, bad_) => {
    expect(() => bad({ ...selfPost, rateLimit: bad_ })).toThrow(/rateLimit\.max/);
  });

  it.each([
    ['windowMs below one second', { max: 5, windowMs: 999 }],
    ['windowMs 0', { max: 5, windowMs: 0 }],
    ['windowMs fractional', { max: 5, windowMs: 1000.5 }],
    ['windowMs Infinity', { max: 5, windowMs: Number.POSITIVE_INFINITY }],
  ])('rejects %s', (_name, bad_) => {
    expect(() => bad({ ...selfPost, rateLimit: bad_ })).toThrow(/rateLimit\.windowMs/);
  });

  it('the boundary values define: max 1, windowMs 1000', () => {
    expect(() => bad({ ...selfPost, rateLimit: { max: 1, windowMs: 1000 } })).not.toThrow();
  });

  it('an org route may declare neither (they belong to self routes)', () => {
    expect(() => bad({ ...orgPost, rateLimit: policy })).toThrow(/self routes only/);
    expect(() => bad({ ...orgPost, requireVerifiedEmail: true })).toThrow(/self routes only/);
  });

  it('requireVerifiedEmail is true or absent: false is refused (a flag that says nothing is a mistake)', () => {
    expect(() => bad({ ...selfPost, requireVerifiedEmail: false })).toThrow(/true or absent/);
  });
});

/** Non-GET self routes that do not declare a rate limit. Generated over a table, so a negative control can feed it a bad one. */
function selfWritesWithoutRateLimit(routes: readonly RouteDef[]): string[] {
  return routes
    .filter((def) => def.scope === 'self' && def.method !== 'GET' && def.rateLimit === undefined)
    .map((def) => `${def.method} ${def.path}`);
}

describe('the real ROUTES: rate limits and the verified-email flag (generated checks)', () => {
  it('every non-GET self route declares a rate limit (and the list of such routes is not empty)', () => {
    const selfWrites = ROUTES.filter((def) => def.scope === 'self' && def.method !== 'GET');
    expect(
      selfWrites.length,
      'no non-GET self route: this check would be vacuous',
    ).toBeGreaterThanOrEqual(1);
    expect(selfWrites.map((def) => `${def.method} ${def.path}`)).toContain('POST /api/orgs');
    expect(selfWritesWithoutRateLimit(ROUTES)).toEqual([]);
    for (const def of selfWrites) {
      expect(def.rateLimit?.max, `${def.method} ${def.path}`).toBeGreaterThanOrEqual(1);
    }
  });

  it('negative control: the check does fail for a non-GET self route with no rateLimit', () => {
    const unlimited = defineRoute(selfPost);
    expect(selfWritesWithoutRateLimit([unlimited])).toEqual(['POST /api/orgs']);
    expect(selfWritesWithoutRateLimit([defineRoute(selfGet)])).toEqual([]);
  });

  it('POST /api/orgs is limited to 5 per hour (spec §5.3)', () => {
    expect(
      ROUTES.find((def) => def.method === 'POST' && def.path === '/api/orgs')?.rateLimit,
    ).toEqual({
      max: 5,
      windowMs: 3_600_000,
    });
  });

  it('requireVerifiedEmail is a declaration flag outside the matrix (I2), used by org:create and nothing else', () => {
    const flagged = ROUTES.filter((def) => def.requireVerifiedEmail).map(
      (def) => `${def.method} ${def.path}`,
    );
    expect(flagged).toEqual(['POST /api/orgs']);
    // Every route that carries the org:create action carries the flag, and no org-scoped route has it.
    for (const def of ROUTES) {
      if (def.action === 'org:create') expect(def.requireVerifiedEmail, def.path).toBe(true);
      if (def.scope === 'org') expect(def.requireVerifiedEmail, def.path).toBe(false);
    }
    // The matrix has no field for it: org:create holds no role, whatever the flag says.
    expect(PERMISSIONS['org:create']).toEqual([]);
  });
});

describe('buildRouteTable', () => {
  it('refuses a duplicate (method, path)', () => {
    expect(() => buildRouteTable([defineRoute(selfGet), defineRoute(selfGet)])).toThrow(
      /duplicate route GET \/api\/me/,
    );
  });

  it('allows the same path with another method, and freezes the table', () => {
    const table = buildRouteTable([
      defineRoute(orgGet),
      defineRoute({
        ...orgGet,
        method: 'POST',
        action: 'org:update',
        body: strict,
        audit: 'org.created',
      }),
    ]);
    expect(table).toHaveLength(2);
    expect(Object.isFrozen(table)).toBe(true);
  });
});

describe('the real ROUTES (I2, I5 meta-test)', () => {
  it('is not empty, is frozen, and has no duplicate (method, path)', () => {
    expect(ROUTES.length).toBeGreaterThanOrEqual(1);
    expect(Object.isFrozen(ROUTES)).toBe(true);
    const keys = ROUTES.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('every action is in the matrix; every org route has a role that holds it; every self route has none', () => {
    for (const def of ROUTES) {
      expect(Object.hasOwn(PERMISSIONS, def.action), def.path).toBe(true);
      const roles = PERMISSIONS[def.action];
      if (def.scope === 'org') expect(roles.length, def.path).toBeGreaterThan(0);
      else expect(roles.length, def.path).toBe(0);
    }
  });

  it('I5: every GET declares a :read action and no audit; every non-GET declares an audit action and a body', () => {
    for (const def of ROUTES) {
      if (def.method === 'GET') {
        expect(def.action.endsWith(':read'), def.path).toBe(true);
        expect(def.audit, def.path).toBeUndefined();
      } else {
        expect(def.audit, def.path).toBeDefined();
        expect(def.hasBody, def.path).toBe(true);
      }
    }
  });

  it('there is no public scope: every route is self or org', () => {
    expect(ROUTES.map((r): string => r.scope).filter((s) => s !== 'self' && s !== 'org')).toEqual(
      [],
    );
  });

  it('GET /api/me is declared as a self route with the me:read action', () => {
    expect(ROUTES.find((r) => r.method === 'GET' && r.path === '/api/me')).toMatchObject({
      scope: 'self',
      action: 'me:read',
    });
  });
});

describe('infra() tags', () => {
  it('tags in place, is idempotent for the same name, and refuses a second, different name', () => {
    const fn = (): void => undefined;
    expect(infraNameOf(fn)).toBeUndefined();
    expect(infra('requestId', fn)).toBe(fn);
    expect(infraNameOf(fn)).toBe('requestId');
    expect(() => infra('requestId', fn)).not.toThrow();
    expect(() => infra('clientIp', fn)).toThrow(/already tagged requestId/);
    expect(infraNameOf(fn)).toBe('requestId');
  });

  it('only functions carry a tag: anything else has no infra name and no route declaration', () => {
    expect(infraNameOf({})).toBeUndefined();
    expect(infraNameOf(undefined)).toBeUndefined();
    expect(routeDefOf({ path: '/x', execute: () => undefined })).toBeUndefined();
  });
});

describe('ApiDatabase (type layer of the withTenant ban)', () => {
  it('has withMember and createOrgWithOwner and nothing else', () => {
    expectTypeOf<keyof ApiDatabase>().toEqualTypeOf<'withMember' | 'createOrgWithOwner'>();
    expectTypeOf<ApiDatabase>().not.toHaveProperty('withTenant');
    expectTypeOf<ApiDatabase>().not.toHaveProperty('close');
  });
});
