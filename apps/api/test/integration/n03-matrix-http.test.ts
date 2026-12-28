import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  auditActionCountsByUrl,
  installUpdateLedgerByUrl,
  readUpdateLedgerByUrl,
  snapshotRowsByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import { buildRouteTable } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';
import { assertSharedActorsIntact, openActors } from '../support/actors.js';
import type { Actors } from '../support/actors.js';
import { PROBE_ROUTES } from '../support/probe-routes.js';
import {
  SNAPSHOT_TABLES,
  VALID_REQUESTS,
  matrixCases,
  perform,
  provisionMatrix,
  snapshot,
  validRequestFor,
} from '../support/route-cases.js';
import type { MatrixCase } from '../support/route-cases.js';
import { addressBook, openStack } from '../support/stack.js';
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
  // M2c-1 (spec §4.3, written by hand): only owner and admin rename the org and create projects.
  'org:update': ['owner', 'admin'],
  'project:create': ['owner', 'admin'],
  // M2c-3 (spec §4.3, written by hand): everyone lists the members and may leave; only owner and admin change a role or remove.
  'member:read': ALL,
  'member:role_change': ['owner', 'admin'],
  'member:remove': ['owner', 'admin'],
  'member:leave': ALL,
};

let stack: Stack;
let actors: Actors;
let cases: MatrixCase[];
const TABLE = buildRouteTable([...ROUTES, ...PROBE_ROUTES]);
/** Tables any route of the registry is declared to UPDATE (read from the hand-written VALID_REQUESTS, not from the code). */
const UPDATE_TABLES: readonly string[] = [
  ...new Set(Object.values(VALID_REQUESTS).flatMap((v) => Object.keys(v.updates ?? {}))),
];

beforeAll(async () => {
  stack = await openStack({ probeRoutes: PROBE_ROUTES });
  actors = await openActors(stack, 20);
  // Test-only update ledger (harness, owner role, a separate schema the app role cannot reach), installed AFTER the actors
  // exist so their setup writes are not in it: every UPDATE below is then recorded with its exact changed columns.
  await installUpdateLedgerByUrl(stack.db.ownerUrl, UPDATE_TABLES);
  // M2c-3: the disposable targets and actors of the consuming routes are created HERE, in the top-level hook, which vitest
  // runs BEFORE the describe-level hook that takes the "before" snapshots. So the provisioned users, sessions and
  // memberships are part of "before", and the declared deltas count only what the requests under test wrote.
  cases = await provisionMatrix(stack, matrixCases(TABLE, actors), addressBook(31));
});
afterAll(async () => {
  try {
    await assertSharedActorsIntact(stack, actors);
  } finally {
    await actors.close();
    await stack.close();
  }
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
  let rowsBefore: Awaited<ReturnType<typeof snapshotRowsByUrl>>;
  let auditBefore: Record<string, number>;
  /** Valid-body calls that returned the status their declaration promises, per route. */
  const succeeded = new Map<string, number>();
  beforeAll(async () => {
    before = await snapshot(stack);
    rowsBefore = await snapshotRowsByUrl(stack.db.ownerUrl, UPDATE_TABLES);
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
    // 2 allowed roles (owner, admin) x 2 orgs reach each M2c-1 write route exactly once.
    for (const key of [
      'PATCH /api/orgs/:orgId',
      'POST /api/orgs/:orgId/projects',
      'PATCH /api/orgs/:orgId/projects/:projectId',
      // M2c-3: owner and admin of both orgs change a role and remove a member: 2 x 2 = 4 each.
      'PATCH /api/orgs/:orgId/members/:userId',
      'DELETE /api/orgs/:orgId/members/:userId',
    ]) {
      expect(succeeded.get(key), key).toBe(4);
    }
    // All four roles of both orgs leave (each with its own disposable actor): 4 x 2 = 8.
    expect(succeeded.get('POST /api/orgs/:orgId/leave')).toBe(8);
  });

  it('exactly the declared writes: undeclared tables are byte-identical, declared ones grow by exactly the declared number', async () => {
    const after = await snapshot(stack);
    const auditAfter = await auditActionCountsByUrl(stack.db.ownerUrl);
    // Expected rows per table = sum over routes of (successful valid calls x the rows its declaration promises).
    const expectedRows = new Map<string, number>();
    const expectedAudit = new Map<string, number>();
    /** `table|col,col` -> number of UPDATEs (one row each) the successful calls must have made. */
    const expectedUpdates = new Map<string, number>();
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
      for (const [table, columns] of Object.entries(declared.updates ?? {})) {
        const k = `${table}|${[...columns].sort().join(',')}`;
        expectedUpdates.set(k, (expectedUpdates.get(k) ?? 0) + calls);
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
      const updated = [...expectedUpdates.keys()].some((k) => k.startsWith(`${table}|`));
      if (expected === 0 && updated) {
        // Declared UPDATEs only: same number of rows, different contents. WHICH rows and WHICH columns: the ledger below.
        expect(a.rows, `${table}: an UPDATE-only table must keep its row count`).toBe(b.rows);
        expect(a.md5, `${table}: the declared UPDATEs changed nothing`).not.toBe(b.md5);
      } else if (expected === 0) {
        expect(a, `${table}: rows/md5 changed with no declared delta`).toEqual(b);
      } else {
        expect(a.rows - b.rows, `${table}: rows added`).toBe(expected);
        expect(a.md5, `${table}: contents did not change`).not.toBe(b.md5);
      }
    }
    // EXACT UPDATEs: the ledger holds one entry per updated row, with the exact set of changed columns. A double UPDATE,
    // an UPDATE of an undeclared column (a granted one such as archived_at counts) or of an undeclared table all differ.
    const ledger = await readUpdateLedgerByUrl(stack.db.ownerUrl);
    const actualUpdates = new Map<string, number>();
    for (const entry of ledger) {
      const k = `${entry.table}|${[...entry.changed].sort().join(',')}`;
      actualUpdates.set(k, (actualUpdates.get(k) ?? 0) + 1);
    }
    expect(
      expectedUpdates.size,
      'no declared UPDATE: this check would assert nothing',
    ).toBeGreaterThanOrEqual(2);
    expect(
      Object.fromEntries([...actualUpdates].sort()),
      'UPDATEs by table and changed columns',
    ).toEqual(Object.fromEntries([...expectedUpdates].sort()));
    // Every ledger row is one of the four fixture rows, and per-row md5: exactly those rows changed, no other row did.
    // memberships: ONLY the rows that were provisioned for a cell (disposable targets and leaving actors). A shared actor's
    // row in this set would mean a request consumed it, and `touched` below must equal the rows whose md5 changed.
    const provisionedMemberships = new Set(cases.flatMap((c) => [...(c.membershipIds ?? [])]));
    const fixtureIds = new Map([
      ['orgs', new Set([actors.A.orgId, actors.B.orgId])],
      ['projects', new Set([actors.A.fixtures.project, actors.B.fixtures.project])],
      ['memberships', provisionedMemberships],
    ]);
    const rowsAfter = await snapshotRowsByUrl(stack.db.ownerUrl, UPDATE_TABLES);
    for (const table of UPDATE_TABLES) {
      const touched = new Set(ledger.filter((e) => e.table === table).map((e) => e.rowId));
      expect(touched.size, `${table}: touched rows`).toBeGreaterThanOrEqual(1);
      for (const id of touched) expect(fixtureIds.get(table)?.has(id), `${table} ${id}`).toBe(true);
      const prior = rowsBefore[table] ?? {};
      const now = rowsAfter[table] ?? {};
      const changed = Object.keys(prior).filter((k) => prior[k] !== now[k]);
      expect(new Set(changed), `${table}: rows whose contents changed`).toEqual(touched);
      expect(
        Object.keys(prior).every((k) => k in now),
        `${table}: a row vanished`,
      ).toBe(true);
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
