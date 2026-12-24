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
  fillPath,
  matrixCases,
  sameResponse,
  tenantCases,
  validBodyFor,
} from '../support/route-cases.js';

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
    expect(() => validBodyFor(unlisted)).toThrow(/valid body/i);
  });
});

describe('tenantCases', () => {
  const cases = tenantCases(TABLE, actors);

  it("is not empty, and an empty table yields nothing (so the suites' own non-empty assertions are what guard)", () => {
    expect(cases.length).toBeGreaterThanOrEqual(1);
    expect(tenantCases(buildRouteTable([]), actors)).toEqual([]);
  });

  it('covers every org route with every kind (mixed-id only where a child id exists), from both orgs', () => {
    const orgRoutes = TABLE.filter((def) => def.scope === 'org');
    for (const def of orgRoutes) {
      for (const kind of ['unauthenticated', 'foreign-org', 'malformed-org', 'own'] as const) {
        expect(
          cases.some((c) => c.def === def && c.kind === kind),
          `${def.path} ${kind}`,
        ).toBe(true);
      }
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
