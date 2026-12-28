import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { freshId } from '../../../../packages/db/test/harness/owner-url.js';
import { buildRouteTable } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';
import { assertSharedActorsIntact, openActors, ROLES } from '../support/actors.js';
import type { Actors } from '../support/actors.js';
import { parseJson } from '../support/http.js';
import type { HttpResult } from '../support/http.js';
import { recordProbe } from '../support/probe-log.js';
import { PROBE_ROUTES } from '../support/probe-routes.js';
import { perform, sameResponse, tenantCases } from '../support/route-cases.js';
import { openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N15, org probing, and probe P-B5 (spec §8, T10): can a signed-in user tell an org that does not exist from an org that
 * exists but is not theirs? Both must look the same: status, body and headers, apart from the request id (and the ETag
 * Express derives from a body that contains it). Timing is NOT asserted (flaky; recorded nowhere as a claim).
 */
let stack: Stack;
let actors: Actors;
const TABLE = buildRouteTable([...ROUTES, ...PROBE_ROUTES]);

beforeAll(async () => {
  stack = await openStack({ probeRoutes: PROBE_ROUTES });
  actors = await openActors(stack, 21);
});
afterAll(async () => {
  try {
    await assertSharedActorsIntact(stack, actors);
  } finally {
    await actors.close();
    await stack.close();
  }
});

const get = (path: string, actor: (typeof actors.A.users)['owner']): Promise<HttpResult> =>
  perform(stack, { method: 'GET', path, body: undefined }, actor);

describe('N15 / P-B5: unknown org versus non-member org', () => {
  it('for every org A role: org B, a fresh unknown id, a malformed id and an unknown sub-path answer identically', async () => {
    let compared = 0;
    for (const role of ROLES) {
      const actor = actors.A.users[role];
      const nonMember = await get(`/api/orgs/${actors.B.orgId}`, actor);
      const unknown = await get(`/api/orgs/${freshId()}`, actor);
      const malformed = await get('/api/orgs/not-a-uuid', actor);
      const unknownPath = await get(`/api/orgs/${freshId()}/nothing`, actor);
      expect(nonMember.status, role).toBe(404);
      for (const [name, other] of [
        ['unknown id', unknown],
        ['malformed id', malformed],
        ['unknown path', unknownPath],
      ] as const) {
        expect(other.status, `${role} ${name}`).toBe(404);
        expect(
          sameResponse(nonMember, other).differences,
          `${role}: non-member vs ${name}`,
        ).toEqual([]);
        compared += 1;
      }
      if (role === 'owner') {
        recordProbe('P-B5', {
          status: nonMember.status,
          bodyKeys: Object.keys((parseJson(nonMember) as { error: object }).error).sort(),
          bodyCode: (parseJson(nonMember) as { error: { code: string } }).error.code,
          headerNamesNonMember: Object.keys(nonMember.headers).sort(),
          headerNamesUnknown: Object.keys(unknown.headers).sort(),
          contentLength: [nonMember.headers['content-length'], unknown.headers['content-length']],
          etagDiffers: nonMember.headers.etag !== unknown.headers.etag,
          requestIdDiffers: nonMember.headers['x-request-id'] !== unknown.headers['x-request-id'],
        });
      }
    }
    expect(compared, 'nothing was compared').toBe(ROLES.length * 3);
  });

  it('the same holds for every generated org route, child routes included (org B ids versus ids that exist nowhere)', async () => {
    const list = tenantCases(TABLE, actors).filter((c) => c.kind === 'foreign-org');
    expect(list.length, 'the generator produced no foreign-org case').toBeGreaterThanOrEqual(1);
    for (const c of list) {
      expect(c.baseline, c.label).toBeDefined();
      if (c.baseline === undefined) continue;
      const nonMember = await perform(stack, c.request, c.actor);
      const unknown = await perform(stack, c.baseline, c.actor);
      expect(nonMember.status, c.label).toBe(404);
      expect(sameResponse(nonMember, unknown).differences, c.label).toEqual([]);
    }
  });

  it('control: a member of org A reads org A (so the 404s are not a broken setup)', async () => {
    for (const role of ROLES) {
      const res = await get(`/api/orgs/${actors.A.orgId}`, actors.A.users[role]);
      expect(res.status, role).toBe(200);
    }
  });

  it('control: the comparison can fail (a 404 and a 200 differ) and only the request id is masked', async () => {
    const actor = actors.A.users.owner;
    const own = await get(`/api/orgs/${actors.A.orgId}`, actor);
    const foreign = await get(`/api/orgs/${actors.B.orgId}`, actor);
    expect(sameResponse(own, foreign).differences.length).toBeGreaterThanOrEqual(1);
    const second = await get(`/api/orgs/${actors.B.orgId}`, actor);
    expect(foreign.headers['x-request-id']).not.toBe(second.headers['x-request-id']);
    expect(sameResponse(foreign, second).differences).toEqual([]);
  });
});
