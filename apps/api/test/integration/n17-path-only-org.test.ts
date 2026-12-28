import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { snapshotRowsByUrl } from '../../../../packages/db/test/harness/owner-url.js';
import { buildRouteTable } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';
import {
  assertSharedActorsIntact,
  openActors,
  provisionActor,
  provisionTarget,
} from '../support/actors.js';
import type { Actors } from '../support/actors.js';
import { parseJson } from '../support/http.js';
import { PROBE_ROUTES } from '../support/probe-routes.js';
import {
  fillPath,
  orgIdInjections,
  perform,
  sameResponse,
  snapshot,
  tenantCases,
  validBodyFor,
  validRequestFor,
} from '../support/route-cases.js';
import type { CaseRequest, TenantCase } from '../support/route-cases.js';
import { addressBook, openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N17 over HTTP (T12, I3, spec §8): the org id comes from the PATH only. A header or query parameter that names another
 * org has no effect, in either direction: it neither moves a member into the other org nor lets a stranger in.
 * M2c-1 adds the WRITE routes: an org id in the BODY, at the top level or in any nested object, is refused 400 by the
 * strict schema (spec N08/T12: strict bodies reject `orgId`; nothing is written and the other org is untouched), and a
 * header or query naming the other org changes nothing on a real write (the row lands in the PATH org).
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
  try {
    await assertSharedActorsIntact(stack, actors);
  } finally {
    await actors.close();
    await stack.close();
  }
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

const WRITE_ROUTES = TABLE.filter(
  (def) => def.scope === 'org' && def.method !== 'GET' && ROUTES.includes(def),
);

describe("N17 over HTTP, write routes: the org id is the path's, whatever the body, header or query says", () => {
  it('vacuity: the real org write routes are all here, and one of them has a nested object in its body', () => {
    expect(WRITE_ROUTES.map((d) => `${d.method} ${d.path}`).sort()).toEqual([
      'DELETE /api/orgs/:orgId/members/:userId',
      'PATCH /api/orgs/:orgId',
      'PATCH /api/orgs/:orgId/members/:userId',
      'PATCH /api/orgs/:orgId/projects/:projectId',
      'POST /api/orgs/:orgId/leave',
      'POST /api/orgs/:orgId/projects',
    ]);
    const post = WRITE_ROUTES.find((d) => d.method === 'POST');
    expect(post).toBeDefined();
    if (post === undefined) return;
    const injected = orgIdInjections(validBodyFor(post), 'x');
    expect(injected.some((i) => i.where.includes('gatePolicy'))).toBe(true);
  });

  it('an org id in the body (four key names, top level and every nested object) is refused 400 invalid_body, and nothing is written', async () => {
    const before = await snapshot(stack);
    let sent = 0;
    for (const def of WRITE_ROUTES) {
      // The nested object of a project PATCH is only in the body if the caller sends a gate policy: use a body that does.
      const valid: unknown =
        def.method === 'PATCH' && def.path.endsWith(':projectId')
          ? { name: 'n', gatePolicy: { on_inconclusive: 'block' } }
          : validBodyFor(def);
      for (const role of ['owner', 'admin'] as const) {
        const actor = actors.A.users[role];
        // The shared fixture ids (a project, the viewer actor as the member) are safe here: every body below is invalid
        // by construction, so the strict parse answers 400 before any lookup. `perform()` fails if one ever succeeds.
        const path = fillPath(def, actors.A.orgId, actors.A.fixtures);
        expect(path, 'an unfilled path parameter would make this test vacuous').not.toContain(':');
        for (const injection of orgIdInjections(valid, actors.B.orgId)) {
          const res = await perform(
            stack,
            { method: def.method, path, body: injection.body },
            actor,
          );
          const label = `${role} ${def.method} ${def.path} + ${injection.where}`;
          expect(res.status, label).toBe(400);
          expect((parseJson(res) as { error: { code: string } }).error.code, label).toBe(
            'invalid_body',
          );
          sent += 1;
        }
      }
    }
    // Hand count: 4 key names x (object nodes of the valid body) x 2 roles. Object nodes: PATCH org 1, POST projects 2
    // (body + gatePolicy), PATCH project 2 (name + gatePolicy), PATCH member 1, DELETE member 1, leave 1 = 8 nodes.
    expect(sent, 'injections sent').toBe(4 * 8 * 2);
    expect(await snapshot(stack), 'a refused body must write nothing, in either org').toEqual(
      before,
    );
  });

  it('a body that names the OTHER org is not 404 for a member of the path org (it is read as the path org, then refused as a body)', async () => {
    // Pins the order of the pipeline: membership of the PATH org first (so 400, not 404), the body second.
    const res = await perform(
      stack,
      {
        method: 'PATCH',
        path: `/api/orgs/${actors.A.orgId}`,
        body: { name: 'x', orgId: actors.B.orgId },
      },
      actors.A.users.owner,
    );
    expect(res.status).toBe(400);
  });

  it('a header or query naming the other org on a VALID write changes nothing: the row lands in the path org', async () => {
    const headerVariants: { name: string; headers: Record<string, string>; query: string }[] = [
      ...HEADER_NAMES.map((name) => ({
        name: `header ${name}`,
        headers: { [name]: actors.B.orgId },
        query: '',
      })),
      { name: 'query orgId', headers: {}, query: `?orgId=${actors.B.orgId}` },
    ];
    const tables = ['orgs', 'projects', 'memberships'];
    const next = addressBook(39);
    let sent = 0;
    for (const def of WRITE_ROUTES) {
      const key = `${def.method} ${def.path}`;
      const isMemberRoute = def.path.includes('/members/') || def.path.endsWith('/leave');
      for (const v of headerVariants) {
        // Amendment 1: a request that CAN succeed never carries the shared fixture member. A member route gets a
        // disposable target (PATCH, DELETE) or a disposable non-owner actor (leave) per variant.
        let actor = actors.A.users.owner;
        let ids: { project: string; member: string } = actors.A.fixtures;
        let ownRow: string | undefined;
        if (key.endsWith('/members/:userId')) {
          const target = await provisionTarget(stack, actors.A, 'viewer');
          ids = { ...ids, member: target.userId };
          ownRow = target.membershipId;
        } else if (def.path.endsWith('/leave')) {
          const leaver = await provisionActor(stack, actors.A, 'member', next());
          actor = leaver;
          ownRow = leaver.membershipId;
        }
        const path = fillPath(def, actors.A.orgId, ids) + v.query;
        expect(path, 'an unfilled path parameter').not.toContain(':');
        const rowsBefore = await snapshotRowsByUrl(stack.db.ownerUrl, tables);
        const res = await perform(
          stack,
          { method: def.method, path, body: validBodyFor(def) },
          actor,
          v.headers,
        );
        const label = `${def.method} ${def.path} + ${v.name}`;
        expect(res.status, label).toBe(validRequestFor(def)?.status);
        const rowsAfter = await snapshotRowsByUrl(stack.db.ownerUrl, tables);
        const changed = (table: string): string[] =>
          Object.keys(rowsBefore[table] ?? {}).filter(
            (k) => rowsBefore[table]?.[k] !== rowsAfter[table]?.[k],
          );
        // The other org's org row and project row are byte-identical.
        expect(rowsAfter.orgs?.[actors.B.orgId], `${label}: org B`).toBe(
          rowsBefore.orgs?.[actors.B.orgId],
        );
        expect(rowsAfter.projects?.[actors.B.fixtures.project], `${label}: project of B`).toBe(
          rowsBefore.projects?.[actors.B.fixtures.project],
        );
        if (isMemberRoute) {
          // Exactly the disposable membership row changed; no other membership row of either org did.
          expect(changed('memberships'), label).toEqual([ownRow]);
          expect(changed('orgs'), label).toEqual([]);
          expect(changed('projects'), label).toEqual([]);
        } else if (def.method === 'PATCH') {
          const target = def.path.endsWith(':projectId')
            ? { table: 'projects', id: actors.A.fixtures.project }
            : { table: 'orgs', id: actors.A.orgId };
          expect(changed(target.table), label).toEqual([target.id]);
        } else {
          // POST: the new project is readable under A (own role) and absent under B (owner of B).
          const id = (parseJson(res) as { project: { id: string } }).project.id;
          const inA = await perform(
            stack,
            { method: 'GET', path: `/api/orgs/${actors.A.orgId}/projects/${id}`, body: undefined },
            actors.A.users.owner,
          );
          const inB = await perform(
            stack,
            { method: 'GET', path: `/api/orgs/${actors.B.orgId}/projects/${id}`, body: undefined },
            actors.B.users.owner,
          );
          expect([inA.status, inB.status], label).toEqual([200, 404]);
        }
        sent += 1;
      }
    }
    expect(sent).toBe(WRITE_ROUTES.length * headerVariants.length);
  });
});
