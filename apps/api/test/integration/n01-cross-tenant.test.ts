import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildRouteTable } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';
import { assertSharedActorsIntact, openActors } from '../support/actors.js';
import type { Actors } from '../support/actors.js';
import { parseJson } from '../support/http.js';
import { PROBE_ROUTES } from '../support/probe-routes.js';
import { perform, sameResponse, snapshot, tenantCases } from '../support/route-cases.js';
import type { TenantCase } from '../support/route-cases.js';
import { openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N01 (T1, spec §8): the cross-tenant HTTP suite, GENERATED from the route registry (the real `ROUTES` plus the
 * test-only probe routes, which exist so the child-id and write-verb branches are not vacuous before 2c). Two orgs,
 * one user per role. For every org route: an org A user with org B's id gets 404; an org A user with org A's id and a
 * CHILD id that belongs to org B gets 404; no session gets 401. Every 404 must be indistinguishable from the 404 for an
 * id that exists nowhere (status, body, headers; only the request id differs). Afterwards an owner-role snapshot proves
 * nothing was written.
 */
let stack: Stack;
let actors: Actors;
let cases: TenantCase[];
const TABLE = buildRouteTable([...ROUTES, ...PROBE_ROUTES]);

beforeAll(async () => {
  stack = await openStack({ probeRoutes: PROBE_ROUTES });
  actors = await openActors(stack, 19);
  cases = tenantCases(TABLE, actors);
});
afterAll(async () => {
  try {
    await assertSharedActorsIntact(stack, actors);
  } finally {
    await actors.close();
    await stack.close();
  }
});

const ofKind = (kind: TenantCase['kind']): TenantCase[] => cases.filter((c) => c.kind === kind);

describe('N01: the generator is not vacuous', () => {
  it('produces cases of every kind for every org route, in both directions', () => {
    expect(cases.length, 'the generator produced no case').toBeGreaterThanOrEqual(1);
    const orgRoutes = TABLE.filter((def) => def.scope === 'org');
    expect(orgRoutes.length).toBeGreaterThanOrEqual(2);
    for (const def of orgRoutes) {
      for (const kind of ['unauthenticated', 'foreign-org', 'malformed-org'] as const) {
        expect(
          cases.filter((c) => c.def === def && c.kind === kind).length,
          `${def.method} ${def.path} has no ${kind} case`,
        ).toBeGreaterThanOrEqual(1);
      }
      // `own` exists for GET routes only: an own write answers 200/201 AND writes, which the "nothing written" snapshot
      // of this suite cannot allow. Writes on their own org are N03's and N17's (body section) job.
      expect(
        cases.filter((c) => c.def === def && c.kind === 'own').length >= 1,
        `${def.method} ${def.path}: own case present iff GET`,
      ).toBe(def.method === 'GET');
      if (Object.keys(def.params).length > 0) {
        expect(
          cases.filter((c) => c.def === def && c.kind === 'mixed-id').length,
          `${def.method} ${def.path} has a child id but no mixed-id case`,
        ).toBeGreaterThanOrEqual(1);
      }
    }
    const mixed = ofKind('mixed-id');
    expect(
      mixed.some((c) => c.def.method === 'GET'),
      'no mixed-id case on a GET',
    ).toBe(true);
    expect(
      mixed.some((c) => c.def.method !== 'GET'),
      'no mixed-id case on a write verb',
    ).toBe(true);
    for (const kind of ['foreign-org', 'mixed-id'] as const) {
      const homes = new Set(ofKind(kind).map((c) => c.home));
      expect([...homes].sort(), `${kind} must run from org A and from org B`).toEqual(['A', 'B']);
    }
  });
});

describe('N01: org A and org B cannot see each other', () => {
  let before: Awaited<ReturnType<typeof snapshot>>;
  beforeAll(async () => {
    before = await snapshot(stack);
  });

  it('control: a member reads their OWN org and own child (so the 404s below are about the foreign ids)', async () => {
    const own = ofKind('own');
    expect(own.length).toBeGreaterThanOrEqual(1);
    // `own` is generated for GET routes only (plan F8): a write route's own-org request writes and answers by declaration.
    expect(own.every((c) => c.def.method === 'GET')).toBe(true);
    for (const c of own) {
      const res = await perform(stack, c.request, c.actor);
      expect(res.status, c.label).toBe(200);
      if (c.def.path === '/api/orgs/:orgId') {
        // The answer names the caller's own org and their real role (a constant role would pass the status check).
        const body = parseJson(res) as { org: { id: string }; role: string };
        expect(body.org.id, c.label).toBe(actors[c.home].orgId);
        expect(body.role, c.label).toBe(c.actor?.role);
      }
    }
  });

  it('no session: 401 on every org route', async () => {
    const list = ofKind('unauthenticated');
    expect(list.length).toBeGreaterThanOrEqual(1);
    for (const c of list) {
      const res = await perform(stack, c.request, c.actor);
      expect(res.status, c.label).toBe(401);
      const body = parseJson(res) as { error: { code: string } };
      expect(body.error.code, c.label).toBe('unauthenticated');
    }
  });

  for (const kind of ['foreign-org', 'malformed-org', 'mixed-id'] as const) {
    it(`${kind}: 404, byte-identical to the 404 for an id that exists nowhere (apart from the request id)`, async () => {
      const list = ofKind(kind);
      expect(list.length, `no ${kind} case`).toBeGreaterThanOrEqual(1);
      for (const c of list) {
        expect(c.baseline, c.label).toBeDefined();
        if (c.baseline === undefined) continue;
        const res = await perform(stack, c.request, c.actor);
        const nowhere = await perform(stack, c.baseline, c.actor);
        expect(res.status, c.label).toBe(404);
        expect(nowhere.status, `${c.label} (baseline)`).toBe(404);
        const body = parseJson(res) as { error: { code: string } };
        expect(body.error.code, c.label).toBe('not_found');
        expect(sameResponse(res, nowhere).differences, c.label).toEqual([]);
        // M2c-1: also byte-identical to the 404 of a path that matches NO route at all (under the caller's own org), so a
        // route-specific 404 (another code, an `entity`, an extra header) is seen even when both ids would share it.
        const noRoute = await perform(
          stack,
          {
            method: 'GET',
            path: `/api/orgs/${actors[c.home].orgId}/no-such-route`,
            body: undefined,
          },
          c.actor,
        );
        expect(noRoute.status, `${c.label} (no such route)`).toBe(404);
        expect(sameResponse(res, noRoute).differences, `${c.label} vs an unknown path`).toEqual([]);
      }
    });
  }

  it('the real project routes are covered: a mixed-id case exists on GET and PATCH of /projects/:projectId, in both directions', () => {
    for (const method of ['GET', 'PATCH']) {
      const mine = ofKind('mixed-id').filter(
        (c) => c.def.path === '/api/orgs/:orgId/projects/:projectId' && c.def.method === method,
      );
      expect(mine.length, `${method} /projects/:projectId`).toBeGreaterThanOrEqual(2);
      expect(new Set(mine.map((c) => c.home))).toEqual(new Set(['A', 'B']));
    }
    // A write route without a child id still gets the foreign-org case with a VALID body (a missing tenant check would write).
    expect(
      ofKind('foreign-org').some(
        (c) => c.def.method === 'POST' && c.def.path === '/api/orgs/:orgId/projects',
      ),
    ).toBe(true);
    expect(
      ofKind('foreign-org').some(
        (c) => c.def.method === 'PATCH' && c.def.path === '/api/orgs/:orgId',
      ),
    ).toBe(true);
  });

  it('M2c-3: the member routes are covered: a mixed-id case on PATCH and DELETE of /members/:userId (a member id of the OTHER org), in both directions, and a foreign-org case for every member route', () => {
    for (const method of ['PATCH', 'DELETE']) {
      const mine = ofKind('mixed-id').filter(
        (c) => c.def.path === '/api/orgs/:orgId/members/:userId' && c.def.method === method,
      );
      // owner and admin hold the action: 2 roles x 2 directions
      expect(mine.length, `${method} /members/:userId`).toBe(4);
      expect(new Set(mine.map((c) => c.home))).toEqual(new Set(['A', 'B']));
      for (const c of mine) {
        // the path really names the OTHER org's member (the viewer actor), not an id that exists nowhere
        const other = c.home === 'A' ? actors.B : actors.A;
        expect(c.request.path, c.label).toContain(other.fixtures.member);
        expect(c.baseline?.path, c.label).not.toContain(other.fixtures.member);
      }
    }
    for (const [method, path] of [
      ['GET', '/api/orgs/:orgId/members'],
      ['PATCH', '/api/orgs/:orgId/members/:userId'],
      ['DELETE', '/api/orgs/:orgId/members/:userId'],
      ['POST', '/api/orgs/:orgId/leave'],
    ] as const) {
      expect(
        ofKind('foreign-org').some((c) => c.def.method === method && c.def.path === path),
        `${method} ${path}: foreign-org case`,
      ).toBe(true);
    }
  });

  it('no writes: the owner-role snapshot is unchanged after every case above', async () => {
    const after = await snapshot(stack);
    expect(after).toEqual(before);
    // Not vacuous: the tables the cases target are populated.
    for (const table of ['orgs', 'memberships', 'projects']) {
      expect(before[table]?.rows, table).toBeGreaterThanOrEqual(2);
    }
    // One live session per actor: the snapshot must cover them, or a sliding write would be invisible.
    expect(before.auth_sessions?.rows, 'auth_sessions').toBeGreaterThanOrEqual(8);
  });
});
