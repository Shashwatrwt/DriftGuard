import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildRouteTable } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';
import { openActors } from '../support/actors.js';
import type { Actors } from '../support/actors.js';
import { PROBE_ROUTES } from '../support/probe-routes.js';
import { matrixCases, perform, snapshot } from '../support/route-cases.js';
import type { MatrixCase } from '../support/route-cases.js';
import { openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N03 over HTTP (T2, spec §8): role x action for every route of the registry (the real `ROUTES` plus the test-only
 * probe routes). The ORACLE below is a literal table written by hand: it never calls `can()` and never reads
 * `PERMISSIONS`, so a matrix that fails open cannot make this test agree with itself. Oracle-denied: exactly 403, even
 * with an invalid body (the schema is not consulted for a denied caller). Oracle-allowed: never 401, 403 or 404, because
 * every path parameter is filled with an id that exists in the caller's own org.
 */
const ALL = ['owner', 'admin', 'member', 'viewer'] as const;
const ORACLE: Readonly<Record<string, readonly string[]>> = {
  // Self-scoped: any signed-in user, whatever their role in any org.
  'me:read': ALL,
  'org:read': ALL,
  'project:read': ALL,
  'project:update': ['owner', 'admin'],
};

let stack: Stack;
let actors: Actors;
let cases: MatrixCase[];
const TABLE = buildRouteTable([...ROUTES, ...PROBE_ROUTES]);

beforeAll(async () => {
  stack = await openStack({ probeRoutes: PROBE_ROUTES });
  actors = await openActors(stack, 20);
  cases = matrixCases(TABLE, actors);
});
afterAll(async () => {
  await actors.close();
  await stack.close();
});

const allowed = (c: MatrixCase): boolean => ORACLE[c.def.action]?.includes(c.actor.role) === true;

describe('N03 over HTTP: totality and vacuity', () => {
  it('every route has cases for every role in both orgs, and every action has an oracle row', () => {
    expect(cases.length, 'the generator produced no case').toBeGreaterThanOrEqual(1);
    for (const def of TABLE) {
      expect(Object.hasOwn(ORACLE, def.action), `no oracle row for ${def.action}`).toBe(true);
      const mine = cases.filter((c) => c.def === def);
      expect(mine.length, `${def.method} ${def.path}`).toBe(8);
    }
  });

  it('both branches exist: at least one denied and one allowed case, and a denied case on a write verb', () => {
    expect(
      cases.filter((c) => !allowed(c)).length,
      'no denied case: N03 would be vacuous',
    ).toBeGreaterThanOrEqual(1);
    expect(cases.filter(allowed).length).toBeGreaterThanOrEqual(1);
    expect(cases.some((c) => !allowed(c) && c.def.method !== 'GET')).toBe(true);
  });
});

describe('N03 over HTTP: oracle against the live API', () => {
  let before: Awaited<ReturnType<typeof snapshot>>;
  beforeAll(async () => {
    before = await snapshot(stack);
  });

  it('oracle-denied: exactly 403, with an invalid body and with a valid one', async () => {
    const denied = cases.filter((c) => !allowed(c));
    expect(denied.length).toBeGreaterThanOrEqual(1);
    for (const c of denied) {
      const res = await perform(stack, c.request, c.actor);
      expect(res.status, c.label).toBe(403);
      if (c.validRequest !== undefined) {
        const valid = await perform(stack, c.validRequest, c.actor);
        expect(valid.status, `${c.label} (valid body)`).toBe(403);
      }
    }
  });

  it('oracle-allowed: never 401, 403 or 404 (invalid body on a write: 400; a valid body reaches the handler: 200)', async () => {
    const ok = cases.filter(allowed);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    let writes = 0;
    for (const c of ok) {
      const res = await perform(stack, c.request, c.actor);
      expect([401, 403, 404], c.label).not.toContain(res.status);
      if (c.def.method === 'GET') {
        expect(res.status, c.label).toBe(200);
      } else {
        expect(res.status, c.label).toBe(400);
        expect(c.validRequest, c.label).toBeDefined();
        if (c.validRequest !== undefined) {
          const valid = await perform(stack, c.validRequest, c.actor);
          expect(
            valid.status,
            `${c.label} (valid body: the control that the handler is reachable)`,
          ).toBe(200);
          writes += 1;
        }
      }
    }
    expect(writes, 'no allowed write case reached its handler').toBeGreaterThanOrEqual(1);
  });

  it('no writes: the owner-role snapshot is unchanged', async () => {
    expect(await snapshot(stack)).toEqual(before);
  });
});
