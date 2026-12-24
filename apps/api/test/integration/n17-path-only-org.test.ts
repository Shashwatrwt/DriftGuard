import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildRouteTable } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';
import { openActors } from '../support/actors.js';
import type { Actors } from '../support/actors.js';
import { parseJson } from '../support/http.js';
import { PROBE_ROUTES } from '../support/probe-routes.js';
import { perform, sameResponse, snapshot, tenantCases } from '../support/route-cases.js';
import type { CaseRequest, TenantCase } from '../support/route-cases.js';
import { openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N17 over HTTP (T12, I3, spec §8): the org id comes from the PATH only. A header or query parameter that names another
 * org has no effect, in either direction: it neither moves a member into the other org nor lets a stranger in.
 * (Body variants need a route with a body schema that accepts org-shaped fields: 2c.)
 */
const HEADER_NAMES = [
  'x-org-id',
  'x-orgid',
  'x-tenant-id',
  'org-id',
  'x-driftguard-org-id',
] as const;

let stack: Stack;
let actors: Actors;
let cases: TenantCase[];
const TABLE = buildRouteTable([...ROUTES, ...PROBE_ROUTES]);

beforeAll(async () => {
  stack = await openStack({ probeRoutes: PROBE_ROUTES });
  actors = await openActors(stack, 22);
  cases = tenantCases(TABLE, actors);
});
afterAll(async () => {
  await actors.close();
  await stack.close();
});

const orgIdOf = (label: 'A' | 'B'): string => (label === 'A' ? actors.A.orgId : actors.B.orgId);
const withQuery = (request: CaseRequest, query: string): CaseRequest => ({
  ...request,
  path: `${request.path}?${query}`,
});

/** Every way of naming `other` besides the path, as `{ name, headers | query }`. */
function variants(
  home: string,
  other: string,
): { name: string; headers: Record<string, string>; query: string | undefined }[] {
  return [
    ...HEADER_NAMES.map((name) => ({
      name: `header ${name}`,
      headers: { [name]: other },
      query: undefined,
    })),
    { name: 'query orgId', headers: {}, query: `orgId=${other}` },
    { name: 'query org_id', headers: {}, query: `org_id=${other}` },
    { name: 'query orgId twice', headers: {}, query: `orgId=${home}&orgId=${other}` },
  ];
}

describe('N17 over HTTP: the org id is taken from the path only', () => {
  let before: Awaited<ReturnType<typeof snapshot>>;
  beforeAll(async () => {
    before = await snapshot(stack);
  });

  it('vacuity: there are own-org cases and foreign-org cases to vary', () => {
    expect(cases.filter((c) => c.kind === 'own').length).toBeGreaterThanOrEqual(1);
    expect(cases.filter((c) => c.kind === 'foreign-org').length).toBeGreaterThanOrEqual(1);
  });

  it('own org in the path, the OTHER org named in a header or query: the response is the one without it', async () => {
    const own = cases.filter((c) => c.kind === 'own');
    let sent = 0;
    for (const c of own) {
      const home = orgIdOf(c.home);
      const other = orgIdOf(c.home === 'A' ? 'B' : 'A');
      const baseline = await perform(stack, c.request, c.actor);
      expect(baseline.status, `${c.label} (baseline)`).toBe(200);
      if (c.def.path === '/api/orgs/:orgId') {
        const body = parseJson(baseline) as { org: { id: string }; role: string };
        expect(body.org.id, c.label).toBe(home);
        expect(body.role, c.label).toBe(c.actor?.role);
      }
      for (const v of variants(home, other)) {
        const request = v.query === undefined ? c.request : withQuery(c.request, v.query);
        const res = await perform(stack, request, c.actor, v.headers);
        expect(res.status, `${c.label} + ${v.name}`).toBe(baseline.status);
        expect(sameResponse(res, baseline).differences, `${c.label} + ${v.name}`).toEqual([]);
        if (c.def.path === '/api/orgs/:orgId') {
          expect((parseJson(res) as { org: { id: string } }).org.id, `${c.label} + ${v.name}`).toBe(
            home,
          );
        }
        sent += 1;
      }
    }
    expect(sent, 'no variant was sent').toBeGreaterThanOrEqual(
      own.length * (HEADER_NAMES.length + 3),
    );
  });

  it("a foreign org in the path, the user's OWN org named in a header or query: still 404 (a header cannot grant access)", async () => {
    const foreign = cases.filter((c) => c.kind === 'foreign-org');
    let sent = 0;
    for (const c of foreign) {
      const other = orgIdOf(c.home); // the org the user really belongs to
      const foreignId = orgIdOf(c.home === 'A' ? 'B' : 'A');
      expect(c.baseline, c.label).toBeDefined();
      if (c.baseline === undefined) continue;
      const nowhere = await perform(stack, c.baseline, c.actor);
      for (const v of variants(foreignId, other)) {
        const request = v.query === undefined ? c.request : withQuery(c.request, v.query);
        const res = await perform(stack, request, c.actor, v.headers);
        expect(res.status, `${c.label} + ${v.name}`).toBe(404);
        expect(sameResponse(res, nowhere).differences, `${c.label} + ${v.name}`).toEqual([]);
        sent += 1;
      }
    }
    expect(sent, 'no variant was sent').toBeGreaterThanOrEqual(
      foreign.length * (HEADER_NAMES.length + 3),
    );
  });

  it('no writes: the owner-role snapshot is unchanged', async () => {
    expect(await snapshot(stack)).toEqual(before);
  });
});
