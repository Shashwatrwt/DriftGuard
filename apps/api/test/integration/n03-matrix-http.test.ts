import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { auditActionCountsByUrl } from '../../../../packages/db/test/harness/owner-url.js';
import { buildRouteTable } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';
import { openActors } from '../support/actors.js';
import type { Actors } from '../support/actors.js';
import { PROBE_ROUTES } from '../support/probe-routes.js';
import {
  SNAPSHOT_TABLES,
  VALID_REQUESTS,
  matrixCases,
  perform,
  snapshot,
  validRequestFor,
} from '../support/route-cases.js';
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
  // Self-scoped: any signed-in user, whatever their role in any org (org:create also needs a verified email: N08).
  'me:read': ALL,
  'org:create': ALL,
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
  let auditBefore: Record<string, number>;
  /** Valid-body calls that returned the status their declaration promises, per route. */
  const succeeded = new Map<string, number>();
  beforeAll(async () => {
    before = await snapshot(stack);
    auditBefore = await auditActionCountsByUrl(stack.db.ownerUrl);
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
        const declared = validRequestFor(c.def);
        if (c.validRequest !== undefined && declared !== undefined) {
          const valid = await perform(stack, c.validRequest, c.actor);
          expect(
            valid.status,
            `${c.label} (valid body: the control that the handler is reachable)`,
          ).toBe(declared.status);
          const key = `${c.def.method} ${c.def.path}`;
          succeeded.set(key, (succeeded.get(key) ?? 0) + 1);
          writes += 1;
        }
      }
    }
    expect(writes, 'no allowed write case reached its handler').toBeGreaterThanOrEqual(1);
    // 4 roles x 2 orgs: every user reached the real POST /api/orgs handler exactly once.
    expect(succeeded.get('POST /api/orgs')).toBe(8);
  });

  it('exactly the declared writes: undeclared tables are byte-identical, declared ones grow by exactly the declared number', async () => {
    const after = await snapshot(stack);
    const auditAfter = await auditActionCountsByUrl(stack.db.ownerUrl);
    // Expected rows per table = sum over routes of (successful valid calls x the rows its declaration promises).
    const expectedRows = new Map<string, number>();
    const expectedAudit = new Map<string, number>();
    for (const [key, calls] of succeeded) {
      const declared = VALID_REQUESTS[key];
      expect(declared, key).toBeDefined();
      if (declared === undefined) continue;
      for (const [table, rows] of Object.entries(declared.writes)) {
        expect(SNAPSHOT_TABLES, `declared table ${table} is not snapshotted`).toContain(table);
        expectedRows.set(table, (expectedRows.get(table) ?? 0) + rows * calls);
      }
      for (const [action, n] of Object.entries(declared.auditActions)) {
        expectedAudit.set(action, (expectedAudit.get(action) ?? 0) + n * calls);
      }
    }
    expect(
      expectedRows.size,
      'no declared write: this check would assert nothing',
    ).toBeGreaterThanOrEqual(1);
    for (const table of SNAPSHOT_TABLES) {
      const b = before[table];
      const a = after[table];
      expect(b, `${table}: no snapshot before`).toBeDefined();
      expect(a, `${table}: no snapshot after`).toBeDefined();
      if (b === undefined || a === undefined) continue;
      const expected = expectedRows.get(table) ?? 0;
      if (expected === 0) {
        expect(a, `${table}: rows/md5 changed with no declared delta`).toEqual(b);
      } else {
        expect(a.rows - b.rows, `${table}: rows added`).toBe(expected);
        expect(a.md5, `${table}: contents did not change`).not.toBe(b.md5);
      }
    }
    for (const action of new Set([
      ...Object.keys(auditBefore),
      ...Object.keys(auditAfter),
      ...expectedAudit.keys(),
    ])) {
      expect(
        (auditAfter[action] ?? 0) - (auditBefore[action] ?? 0),
        `audit action ${action}: events added`,
      ).toBe(expectedAudit.get(action) ?? 0);
    }
  });
});
