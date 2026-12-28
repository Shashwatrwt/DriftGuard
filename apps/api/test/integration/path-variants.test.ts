import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildRouteTable } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';
import { assertSharedActorsIntact, openActors } from '../support/actors.js';
import type { Actors } from '../support/actors.js';
import { parseJson } from '../support/http.js';
import { recordProbe } from '../support/probe-log.js';
import { PROBE_ROUTES } from '../support/probe-routes.js';
import {
  INVALID_BODY,
  fillPath,
  perform,
  sameResponse,
  snapshot,
  tenantCases,
} from '../support/route-cases.js';
import type { CaseRequest, TenantCase } from '../support/route-cases.js';
import { openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * Path variants (owner addition, 2026-12-24). Express matches case-insensitively and ignores a trailing slash by default;
 * nothing in our code changes that. So `/api/orgs/<id>/` and `/API/ORGS/<id>` may reach the very same handler, or may not.
 * Whichever it is, the guarantees must hold for the variant exactly as for the canonical path: no session is 401, a
 * foreign org is the same 404 as an org that exists nowhere, an own org is served. The observed behaviour is recorded
 * as probe `path-variants` (status per route and variant), not assumed.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VARIANTS = [
  { name: 'trailing slash', apply: (path: string) => `${path}/` },
  {
    name: 'upper-case path',
    // Only the fixed segments: an id keeps its exact bytes, so this tests path matching, not id parsing.
    apply: (path: string) =>
      path
        .split('/')
        .map((segment) =>
          UUID.test(segment) || segment === 'not-a-uuid' ? segment : segment.toUpperCase(),
        )
        .join('/'),
  },
] as const;

let stack: Stack;
let actors: Actors;
let cases: TenantCase[];
const TABLE = buildRouteTable([...ROUTES, ...PROBE_ROUTES]);

beforeAll(async () => {
  stack = await openStack({ probeRoutes: PROBE_ROUTES });
  actors = await openActors(stack, 24);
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

const vary = (request: CaseRequest, apply: (path: string) => string): CaseRequest => ({
  ...request,
  path: apply(request.path),
});

describe('path variants: the same guarantees as the canonical path', () => {
  let before: Awaited<ReturnType<typeof snapshot>>;
  beforeAll(async () => {
    before = await snapshot(stack);
  });

  it('vacuity: there are cases of each kind to vary, and self routes too', () => {
    for (const kind of ['unauthenticated', 'foreign-org', 'own'] as const) {
      expect(cases.filter((c) => c.kind === kind).length, kind).toBeGreaterThanOrEqual(1);
    }
    expect(TABLE.filter((def) => def.scope === 'self').length).toBeGreaterThanOrEqual(1);
    expect(VARIANTS.length).toBeGreaterThanOrEqual(2);
    // The signed-in viewer sends one request per variant to each rate-limited self route: keep one attempt spare, so
    // a 429 can never hide the status the test expects (perform() also fails on any 429).
    const limited = TABLE.filter((def) => def.scope === 'self' && def.rateLimit !== undefined);
    expect(limited.length, 'no rate-limited self route').toBeGreaterThanOrEqual(1);
    for (const def of limited) {
      expect(VARIANTS.length, `${def.method} ${def.path}`).toBeLessThanOrEqual(
        (def.rateLimit?.max ?? 0) - 1,
      );
    }
  });

  for (const variant of VARIANTS) {
    describe(variant.name, () => {
      it('no session: 401 on every route, org and self', async () => {
        const unauth = cases.filter((c) => c.kind === 'unauthenticated');
        const selfRoutes = TABLE.filter((def) => def.scope === 'self');
        expect(unauth.length).toBeGreaterThanOrEqual(1);
        for (const c of unauth) {
          const res = await perform(stack, vary(c.request, variant.apply), undefined);
          expect(res.status, `${variant.name} ${c.label}`).toBe(401);
          recordProbe('path-variants', {
            variant: variant.name,
            route: `${c.def.method} ${c.def.path}`,
            unauthenticated: res.status,
          });
        }
        for (const def of selfRoutes) {
          const res = await perform(
            stack,
            vary({ method: def.method, path: def.path, body: undefined }, variant.apply),
            undefined,
          );
          expect(res.status, `${variant.name} ${def.method} ${def.path}`).toBe(401);
          recordProbe('path-variants', {
            variant: variant.name,
            route: `${def.method} ${def.path}`,
            unauthenticated: res.status,
          });
        }
      });

      it('foreign org: the same 404 as an org that exists nowhere', async () => {
        const list = cases.filter((c) => c.kind === 'foreign-org');
        expect(list.length).toBeGreaterThanOrEqual(1);
        for (const c of list) {
          expect(c.baseline, c.label).toBeDefined();
          if (c.baseline === undefined) continue;
          const res = await perform(stack, vary(c.request, variant.apply), c.actor);
          const nowhere = await perform(stack, vary(c.baseline, variant.apply), c.actor);
          expect(res.status, `${variant.name} ${c.label}`).toBe(404);
          expect(sameResponse(res, nowhere).differences, `${variant.name} ${c.label}`).toEqual([]);
          recordProbe('path-variants', {
            variant: variant.name,
            route: `${c.def.method} ${c.def.path}`,
            foreign: res.status,
          });
        }
      });

      it('own org: served (200), and the org route still names the path org', async () => {
        const list = cases.filter((c) => c.kind === 'own');
        expect(list.length).toBeGreaterThanOrEqual(1);
        for (const c of list) {
          const res = await perform(stack, vary(c.request, variant.apply), c.actor);
          expect(res.status, `${variant.name} ${c.label}`).toBe(200);
          if (c.def.path === '/api/orgs/:orgId') {
            const home = c.home === 'A' ? actors.A.orgId : actors.B.orgId;
            expect((parseJson(res) as { org: { id: string } }).org.id).toBe(home);
          }
          recordProbe('path-variants', {
            variant: variant.name,
            route: `${c.def.method} ${c.def.path}`,
            own: res.status,
          });
        }
      });

      it("an owner reaches each org WRITE route through the variant (an invalid body: only the route's own strict parse answers 400 invalid_body, nothing is written)", async () => {
        const writes = TABLE.filter((d) => d.scope === 'org' && d.method !== 'GET');
        // 3 org/project routes + 3 member routes + the probe PATCH (hand count: a new route must be added here on purpose).
        expect(writes.length).toBe(7);
        for (const def of writes) {
          // The shared fixture ids are safe ONLY because the body is INVALID_BODY (the strict parse answers 400 before any
          // lookup); `perform()` throws if such a request ever succeeds (amendment 1).
          const path = fillPath(def, actors.A.orgId, actors.A.fixtures);
          expect(path, 'an unfilled path parameter would make this test vacuous').not.toContain(
            ':',
          );
          const res = await perform(
            stack,
            vary({ method: def.method, path, body: INVALID_BODY }, variant.apply),
            actors.A.users.owner,
          );
          expect(res.status, `${variant.name} ${def.method} ${def.path}`).toBe(400);
          expect((parseJson(res) as { error: { code: string } }).error.code).toBe('invalid_body');
        }
      });

      it('a signed-in user reaches the self route through the variant (a write is sent an invalid body: only the route itself answers 400 invalid_body)', async () => {
        for (const def of TABLE.filter((d) => d.scope === 'self')) {
          const write = def.method !== 'GET';
          const res = await perform(
            stack,
            vary(
              { method: def.method, path: def.path, body: write ? INVALID_BODY : undefined },
              variant.apply,
            ),
            actors.A.users.viewer,
          );
          if (write) {
            // An unknown path is 404 not_found and a malformed body is 400 bad_request: only the route's own strict
            // parse says invalid_body, so this proves the handler was reached, and nothing is written.
            expect(res.status, `${variant.name} ${def.method} ${def.path}`).toBe(400);
            expect((parseJson(res) as { error: { code: string } }).error.code).toBe('invalid_body');
          } else {
            expect(res.status, `${variant.name} ${def.path}`).toBe(200);
          }
        }
      });
    });
  }

  it('no writes: the owner-role snapshot is unchanged', async () => {
    expect(await snapshot(stack)).toEqual(before);
  });
});
