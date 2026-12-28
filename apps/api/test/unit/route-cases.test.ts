import { describe, expect, it } from 'vitest';

import type { MemberRole } from '../../../../packages/db/test/harness/owner-url.js';
import { buildRouteTable } from '../../src/http/define-route.js';
import type { RouteDef } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';
import { orgRead } from '../../src/routes/org.js';
import { ROLES } from '../support/actors.js';
import type { Actor, Actors, OrgFixture } from '../support/actors.js';
import type { HttpResult } from '../support/http.js';
import { PROBE_ROUTES, probeProjectGet, probeProjectPatch } from '../support/probe-routes.js';
import {
  INVALID_BODY,
  VALID_REQUESTS,
  fillPath,
  matrixCases,
  matrixLimiterBudget,
  orgIdInjections,
  perform,
  sameResponse,
  tenantCases,
  validBodyFor,
  validRequestFor,
} from '../support/route-cases.js';
import type { Stack } from '../support/stack.js';

/** The generator and the comparator behind N01, N03, N15, N17 and the path variants, tested without Docker. */
const TABLE = buildRouteTable([...ROUTES, ...PROBE_ROUTES]);

function org(label: 'A' | 'B'): OrgFixture {
  const users = Object.fromEntries(
    ROLES.map((role, i): [MemberRole, Actor] => [
      role,
      {
        role,
        userId: `user-${label}-${role}`,
        cookie: `c=${label}${role}`,
        address: `127.9.${label === 'A' ? '1' : '2'}.${String(i + 1)}`,
      },
    ]),
  ) as Record<MemberRole, Actor>;
  return {
    label,
    orgId: `0190aaaa-0000-7000-8000-00000000000${label === 'A' ? '1' : '2'}`,
    fixtures: { project: `0190bbbb-0000-7000-8000-00000000000${label === 'A' ? '1' : '2'}` },
    users,
  };
}
const actors: Actors = { A: org('A'), B: org('B'), close: () => Promise.resolve() };

function response(status: number, body: unknown, headers: Record<string, string> = {}): HttpResult {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
    setCookie: [],
    text: typeof body === 'string' ? body : JSON.stringify(body),
  };
}
const notFound = (requestId: string, headers: Record<string, string> = {}): HttpResult =>
  response(
    404,
    { error: { code: 'not_found', requestId } },
    { 'x-request-id': requestId, ...headers },
  );

describe('fillPath', () => {
  it('fills :orgId and each declared parameter from the given ids', () => {
    expect(fillPath(probeProjectGet, 'ORG', { project: 'PRJ' })).toBe(
      '/api/orgs/ORG/probe-projects/PRJ',
    );
    expect(fillPath(orgRead, 'ORG', {})).toBe('/api/orgs/ORG');
  });

  it('refuses a parameter whose fixture kind has no id (a new kind cannot be silently skipped)', () => {
    const odd = { ...probeProjectGet, params: { projectId: 'dataset' } } as unknown as RouteDef;
    expect(() => fillPath(odd, 'ORG', { project: 'PRJ' })).toThrow(/no fixture/i);
  });
});

describe('validBodyFor', () => {
  it('has a body for every non-GET route of the generated table, and none is invalid for its own schema', () => {
    const writes = TABLE.filter((def) => def.method !== 'GET');
    expect(writes.length).toBeGreaterThanOrEqual(1);
    for (const def of writes) expect(validBodyFor(def), `${def.method} ${def.path}`).toBeDefined();
  });

  it('throws for a non-GET route that has no entry: a route added without a sample fails instead of being skipped', () => {
    const unlisted = { ...probeProjectPatch, path: '/api/orgs/:orgId/unlisted' } as RouteDef;
    expect(() => validBodyFor(unlisted)).toThrow(/valid request/i);
    expect(() => validRequestFor(unlisted)).toThrow(/valid request/i);
  });

  it('a GET has no valid request', () => {
    expect(validRequestFor(probeProjectGet)).toBeUndefined();
  });

  it('POST /api/orgs: a fresh slug per call (a fixed one would 409 from the second user on), a slug the db schema accepts', () => {
    const create = ROUTES.find((d) => d.method === 'POST' && d.path === '/api/orgs');
    expect(create).toBeDefined();
    if (create === undefined) return;
    const a = validBodyFor(create) as { slug: string; name: string };
    const b = validBodyFor(create) as { slug: string; name: string };
    expect(a.slug).not.toBe(b.slug);
    for (const body of [a, b]) {
      expect(Object.keys(body).sort()).toEqual(['name', 'slug']);
      expect(body.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(body.slug.length).toBeLessThanOrEqual(64);
    }
  });

  it('every declared request is internally consistent: audit rows added equal the sum of the audit actions', () => {
    const entries = Object.entries(VALID_REQUESTS);
    expect(entries.length).toBeGreaterThanOrEqual(2);
    for (const [key, entry] of entries) {
      const sum = Object.values(entry.auditActions).reduce((a, b) => a + b, 0);
      expect(entry.writes.audit_events ?? 0, key).toBe(sum);
      expect(entry.status, key).toBeGreaterThanOrEqual(200);
      expect(entry.status, key).toBeLessThan(300);
    }
  });
});

describe('VALID_REQUESTS for the M2c-1 write routes', () => {
  const real = ROUTES.filter((def) => def.method !== 'GET');

  it('has an entry for every real write route, and no entry for a route that does not exist', () => {
    const declared = [...TABLE]
      .filter((def) => def.method !== 'GET')
      .map((def) => `${def.method} ${def.path}`)
      .sort();
    expect(Object.keys(VALID_REQUESTS).sort()).toEqual(declared);
    for (const def of real) expect(validRequestFor(def), `${def.method} ${def.path}`).toBeDefined();
  });

  it("each entry's audit actions include the route's declared audit action (a route cannot declare an audit its test never expects)", () => {
    for (const def of real) {
      const entry = validRequestFor(def);
      if (def.audit === undefined) continue;
      expect(Object.keys(entry?.auditActions ?? {}), `${def.method} ${def.path}`).toContain(
        def.audit,
      );
    }
  });

  it('declared updates name real, grantable columns of one table and a PATCH never declares an insert', () => {
    const granted: Record<string, readonly string[]> = {
      orgs: ['name'],
      projects: ['name', 'gate_policy', 'archived_at'],
    };
    for (const [key, entry] of Object.entries(VALID_REQUESTS)) {
      for (const [table, columns] of Object.entries(entry.updates ?? {})) {
        expect(columns.length, `${key} ${table}`).toBeGreaterThanOrEqual(1);
        for (const column of columns)
          expect(granted[table], `${key}: ${table}.${column}`).toContain(column);
        // an update does not add rows
        expect(entry.writes[table] ?? 0, `${key} ${table}`).toBe(0);
      }
      // the probe route writes nothing (probe-routes.ts); every REAL PATCH must declare what it updates
      if (key.startsWith('PATCH ') && !key.includes('/probe-')) {
        expect(entry.updates, key).toBeDefined();
      }
    }
  });

  it('the project and org-rename bodies are what the route schemas accept, fresh slug per call', () => {
    const create = real.find((d) => d.method === 'POST' && d.path === '/api/orgs/:orgId/projects');
    expect(create).toBeDefined();
    if (create === undefined) return;
    const a = validBodyFor(create) as { slug: string };
    const b = validBodyFor(create) as { slug: string };
    expect(a.slug).not.toBe(b.slug);
    expect(a.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });
});

describe('orgIdInjections (the N17 body variant generator)', () => {
  it('adds each key at the top level and inside every nested object, one at a time, never mutating the input', () => {
    const body = { slug: 's', gatePolicy: { on_inconclusive: 'block' } };
    const out = orgIdInjections(body, 'OTHER');
    expect(out).toHaveLength(2 * 4); // two objects x four keys
    expect(body).toEqual({ slug: 's', gatePolicy: { on_inconclusive: 'block' } });
    const nested = out.filter((o) => o.where.endsWith('gatePolicy'));
    expect(nested).toHaveLength(4);
    for (const o of nested) {
      const b = o.body as { gatePolicy: Record<string, unknown> };
      expect(Object.values(b.gatePolicy)).toContain('OTHER');
    }
  });

  it('a body that is not an object yields nothing', () => {
    expect(orgIdInjections('x', 'OTHER')).toEqual([]);
    expect(orgIdInjections([1], 'OTHER')).toEqual([]);
  });
});

describe('the limiter budget of the generated suites (a 429 must never hide an expected status)', () => {
  it('every user sends fewer requests to each rate-limited route than the limit allows, with one spare', () => {
    const budget = matrixLimiterBudget(TABLE, actors);
    expect(
      budget.length,
      'no rate-limited route in the matrix: this check would be vacuous',
    ).toBeGreaterThanOrEqual(1);
    expect(budget.map((b) => b.route)).toContain('POST /api/orgs');
    // 4 roles x 2 orgs = 8 users, each sending an invalid and a valid request: 2 of 5.
    expect(budget.filter((b) => b.route === 'POST /api/orgs')).toHaveLength(8);
    for (const entry of budget) {
      expect(entry.requests, `${entry.route} ${entry.userId}`).toBeLessThanOrEqual(entry.max - 1);
    }
  });

  it('the budget check can fail: a limit of 2 with the same two requests leaves no spare', () => {
    const tight: RouteDef[] = ROUTES.map((def) =>
      def.rateLimit === undefined ? def : { ...def, rateLimit: { max: 2, windowMs: 3_600_000 } },
    );
    const budget = matrixLimiterBudget(buildRouteTable(tight), actors);
    expect(budget.some((b) => b.requests > b.max - 1)).toBe(true);
  });

  it('perform() treats a 429 as a failure, for a GET and for a write (never an accepted status)', async () => {
    const limited: HttpResult = {
      status: 429,
      headers: { 'retry-after': '3600' },
      setCookie: [],
      text: '{}',
    };
    const fake = {
      request: () => Promise.resolve(limited),
      json: () => Promise.resolve(limited),
    } as unknown as Stack;
    await expect(
      perform(fake, { method: 'GET', path: '/api/me', body: undefined }, undefined),
    ).rejects.toThrow(/rate limiter answered 429 inside a generated suite: GET \/api\/me/);
    await expect(
      perform(fake, { method: 'POST', path: '/api/orgs', body: {} }, undefined),
    ).rejects.toThrow(/rate limiter answered 429 inside a generated suite: POST \/api\/orgs/);
  });

  it('perform() returns every other status untouched (control: the guard is about 429 only)', async () => {
    const ok: HttpResult = { status: 403, headers: {}, setCookie: [], text: '{}' };
    const fake = {
      request: () => Promise.resolve(ok),
      json: () => Promise.resolve(ok),
    } as unknown as Stack;
    expect(await perform(fake, { method: 'GET', path: '/x', body: undefined }, undefined)).toBe(ok);
    expect(await perform(fake, { method: 'POST', path: '/x', body: {} }, undefined)).toBe(ok);
  });
});

describe('tenantCases', () => {
  const cases = tenantCases(TABLE, actors);

  it("is not empty, and an empty table yields nothing (so the suites' own non-empty assertions are what guard)", () => {
    expect(cases.length).toBeGreaterThanOrEqual(1);
    expect(tenantCases(buildRouteTable([]), actors)).toEqual([]);
  });

  it('covers every org route with every kind (mixed-id only where a child id exists, own only for a GET), from both orgs', () => {
    const orgRoutes = TABLE.filter((def) => def.scope === 'org');
    for (const def of orgRoutes) {
      for (const kind of ['unauthenticated', 'foreign-org', 'malformed-org'] as const) {
        expect(
          cases.some((c) => c.def === def && c.kind === kind),
          `${def.method} ${def.path} ${kind}`,
        ).toBe(true);
      }
      // A write answers 201/200 AND writes, so an `own` case would break the "nothing written" snapshot of N01 and the
      // repeated variants of N17 (same slug nine times: 409). Writes are exercised on their own org by N03 and N17-body.
      expect(
        cases.some((c) => c.def === def && c.kind === 'own'),
        `${def.method} ${def.path} own`,
      ).toBe(def.method === 'GET');
      expect(
        cases.some((c) => c.def === def && c.kind === 'mixed-id') ===
          Object.keys(def.params).length > 0,
        def.path,
      ).toBe(true);
    }
    for (const home of ['A', 'B'] as const)
      expect(cases.some((c) => c.home === home && c.kind === 'foreign-org')).toBe(true);
  });

  it('never generates a case for a self route (they have no org to cross)', () => {
    expect(cases.some((c) => c.def.scope === 'self')).toBe(false);
  });

  it('foreign-org: org B id and B fixtures from an A user; baseline: ids that exist nowhere', () => {
    const c = cases.find(
      (x) => x.kind === 'foreign-org' && x.home === 'A' && x.def === probeProjectGet,
    );
    expect(c?.request.path).toBe(
      `/api/orgs/${actors.B.orgId}/probe-projects/${actors.B.fixtures.project}`,
    );
    expect(c?.baseline?.path).not.toContain(actors.B.orgId);
    expect(c?.baseline?.path).not.toContain(actors.A.orgId);
    expect(c?.baseline?.path).not.toContain(actors.B.fixtures.project);
  });

  it("mixed-id: org A in the path with org B's child id; baseline keeps org A and a nowhere child id", () => {
    const c = cases.find(
      (x) => x.kind === 'mixed-id' && x.home === 'A' && x.def === probeProjectGet,
    );
    expect(c?.request.path).toBe(
      `/api/orgs/${actors.A.orgId}/probe-projects/${actors.B.fixtures.project}`,
    );
    expect(c?.baseline?.path.startsWith(`/api/orgs/${actors.A.orgId}/probe-projects/`)).toBe(true);
    expect(c?.baseline?.path).not.toContain(actors.B.fixtures.project);
    expect(c?.baseline?.path).not.toContain(actors.A.fixtures.project);
  });

  it('write routes carry a body the route accepts, and run only as roles that hold the action', () => {
    const writes = cases.filter((c) => c.def === probeProjectPatch && c.kind !== 'unauthenticated');
    expect(writes.length).toBeGreaterThanOrEqual(1);
    for (const c of writes) {
      expect(c.request.body, c.label).toEqual(validBodyFor(probeProjectPatch));
      expect(['owner', 'admin'], c.label).toContain(c.actor?.role);
    }
  });

  it('GET routes run as every role', () => {
    const roles = new Set(
      cases
        .filter((c) => c.def === probeProjectGet && c.kind === 'own' && c.home === 'A')
        .map((c) => c.actor?.role),
    );
    expect([...roles].sort()).toEqual([...ROLES].sort());
  });
});

describe('matrixCases', () => {
  const cases = matrixCases(TABLE, actors);

  it('has 8 cases per route (4 roles x 2 orgs), self routes included', () => {
    expect(cases.length).toBeGreaterThanOrEqual(1);
    for (const def of TABLE) expect(cases.filter((c) => c.def === def)).toHaveLength(8);
    expect(TABLE.some((def) => def.scope === 'self')).toBe(true);
  });

  it("fills fixtures from the caller's OWN org; writes carry the invalid body and a valid twin", () => {
    const patch = cases.filter((c) => c.def === probeProjectPatch);
    expect(patch.length).toBe(8);
    for (const c of patch) {
      expect(c.request.path).toBe(
        `/api/orgs/${c.org.orgId}/probe-projects/${c.org.fixtures.project}`,
      );
      expect(c.request.body).toEqual(INVALID_BODY);
      expect(c.validRequest?.body).toEqual(validBodyFor(probeProjectPatch));
    }
    const gets = cases.filter((c) => c.def === probeProjectGet);
    for (const c of gets) expect(c.validRequest).toBeUndefined();
  });
});

describe('sameResponse (the comparator behind N15 and the 404 equality checks)', () => {
  it('control: two 404s that differ only in the request id (and the etag derived from it) are the same', () => {
    const a = notFound('aaaaaaaaaaaaaaaa', {
      etag: 'W/"1"',
      date: 'Mon, 01 Jan 2026 00:00:00 GMT',
    });
    const b = notFound('bbbbbbbbbbbbbbbb', {
      etag: 'W/"2"',
      date: 'Mon, 01 Jan 2026 00:00:01 GMT',
    });
    expect(a.text).not.toBe(b.text); // the raw bodies differ: masking is what makes them comparable
    expect(sameResponse(a, b)).toEqual({ same: true, differences: [] });
  });

  it('a different status is a difference', () => {
    expect(
      sameResponse(notFound('a'), response(403, { error: { code: 'not_found', requestId: 'a' } }))
        .same,
    ).toBe(false);
  });

  it('a different error code is a difference (the request id mask does not hide it)', () => {
    expect(
      sameResponse(
        notFound('a'),
        response(404, { error: { code: 'forbidden', requestId: 'a' } }, { 'x-request-id': 'a' }),
      ).same,
    ).toBe(false);
  });

  it('an extra body key is a difference', () => {
    const extra = response(
      404,
      { error: { code: 'not_found', requestId: 'a', hint: 'org exists' } },
      { 'x-request-id': 'a' },
    );
    expect(sameResponse(notFound('a'), extra).same).toBe(false);
  });

  it('an extra or different header (other than the masked ones) is a difference', () => {
    expect(sameResponse(notFound('a'), notFound('b', { 'x-extra': '1' })).same).toBe(false);
    expect(
      sameResponse(notFound('a', { 'x-extra': '1' }), notFound('b', { 'x-extra': '2' })).same,
    ).toBe(false);
  });

  it('a body that is not JSON is compared as text', () => {
    expect(sameResponse(response(404, 'one'), response(404, 'two')).same).toBe(false);
    expect(sameResponse(response(404, 'one'), response(404, 'one')).same).toBe(true);
  });
});
