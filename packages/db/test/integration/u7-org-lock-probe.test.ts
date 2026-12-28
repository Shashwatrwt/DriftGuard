import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, newId, seedOrg } from '../harness/index.js';
import type { SeedIds, TestDb } from '../harness/index.js';

/**
 * U7, lock half (M2 spec §4.4, plan §8; results in docs/results/m2c2-probes.md). Probes, not red-first tests: the schema
 * and grants they exercise already exist. They establish, against a real PostgreSQL 17, that the per-org lock the
 * `members` repository takes, `SELECT ... FOR NO KEY UPDATE` on the org's own row as the APP role,
 *   (1) is allowed (FORCE RLS plus the `UPDATE (name)` column grant are enough),
 *   (2) cannot reach another org's row (the lock is INSIDE RLS),
 *   (3) really locks (a second NOWAIT request fails with 55P03),
 *   (4) really BLOCKS (owner-role `pg_blocking_pids` names the holder; `wait_event_type = 'Lock'` for the waiter),
 *   (5) does not over-lock: project and audit inserts of the same org, and the lock of another org, proceed; an org rename
 *       blocks (documented contention).
 */
let db: TestDb;
let app: pg.Pool;
let owner: pg.Pool;
let appPoll: pg.Pool;
let a: SeedIds;
let b: SeedIds;

const LOCK = 'SELECT id FROM orgs WHERE id = $1 FOR NO KEY UPDATE';
const pidOf = (c: pg.PoolClient): number => (c as unknown as { processID: number }).processID;

async function tenantTx(orgId: string): Promise<pg.PoolClient> {
  const c = await app.connect();
  await c.query('BEGIN');
  await c.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
  return c;
}
async function end(c: pg.PoolClient, how: 'COMMIT' | 'ROLLBACK' = 'ROLLBACK'): Promise<void> {
  try {
    await c.query(how);
  } finally {
    c.release();
  }
}
/** Resolves with the promise's value, or 'pending' if it is still pending after `ms`. */
async function within<T>(p: Promise<T>, ms: number): Promise<T | 'pending'> {
  return Promise.race([
    p,
    new Promise<'pending'>((r) =>
      setTimeout(() => {
        r('pending');
      }, ms),
    ),
  ]);
}
async function blockedBy(waiter: number, holder: number, timeoutMs = 5000): Promise<number[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await owner.query<{ b: number[] }>('SELECT pg_blocking_pids($1) AS b', [
      waiter,
    ]);
    const got = rows[0]?.b ?? [];
    if (got.includes(holder) || Date.now() > deadline) return got;
    await new Promise((r) => setTimeout(r, 20));
  }
}

beforeAll(async () => {
  db = await createTestDatabase();
  app = new pg.Pool({ connectionString: db.appUrl, max: 6 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  appPoll = new pg.Pool({ connectionString: db.appUrl, max: 1 });
  a = await seedOrg(app, 'u7a');
  b = await seedOrg(app, 'u7b');
});
afterAll(async () => {
  await app.end();
  await owner.end();
  await appPoll.end();
  await db.drop();
});

describe('U7 lock probe (app role, PostgreSQL 17)', () => {
  it('(1) the app role can take FOR NO KEY UPDATE on its own org row', async () => {
    const c = await tenantTx(a.orgId);
    try {
      expect((await c.query(LOCK, [a.orgId])).rows).toEqual([{ id: a.orgId }]);
    } finally {
      await end(c);
    }
  });

  it('(2) the lock is inside RLS: with app.org_id = A, org B is not visible, so B cannot be locked (0 rows); control: the owner role sees B', async () => {
    const control = await owner.query('SELECT id FROM orgs WHERE id = $1', [b.orgId]);
    expect(control.rows).toEqual([{ id: b.orgId }]);
    const c = await tenantTx(a.orgId);
    try {
      expect((await c.query(LOCK, [b.orgId])).rows).toEqual([]);
    } finally {
      await end(c);
    }
  });

  it('(3) the lock is real: a second request NOWAIT fails with 55P03 while the first holds it, and succeeds after it ends', async () => {
    const holder = await tenantTx(a.orgId);
    const other = await tenantTx(a.orgId);
    try {
      await holder.query(LOCK, [a.orgId]);
      await expect(
        other.query(LOCK.replace('FOR NO KEY UPDATE', 'FOR NO KEY UPDATE NOWAIT'), [a.orgId]),
      ).rejects.toMatchObject({ code: '55P03' });
    } finally {
      await end(other);
      await end(holder);
    }
    const again = await tenantTx(a.orgId);
    try {
      expect(
        (
          await again.query(LOCK.replace('FOR NO KEY UPDATE', 'FOR NO KEY UPDATE NOWAIT'), [
            a.orgId,
          ])
        ).rows,
      ).toHaveLength(1);
    } finally {
      await end(again);
    }
  });

  it('(4) the second request BLOCKS: the owner role sees pg_blocking_pids(waiter) = [holder]; the waiter shows wait_event_type = Lock; it proceeds after COMMIT', async () => {
    const holder = await tenantTx(a.orgId);
    const waiter = await tenantTx(a.orgId);
    await waiter.query("SELECT set_config('lock_timeout', '10000', true)");
    try {
      await holder.query(LOCK, [a.orgId]);
      const pending = waiter.query(LOCK, [a.orgId]);
      const blockers = await blockedBy(pidOf(waiter), pidOf(holder));
      expect(blockers).toEqual([pidOf(holder)]);
      const { rows } = await appPoll.query<{ w: string | null }>(
        'SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid = $1',
        [pidOf(waiter)],
      );
      expect(rows[0]?.w).toBe('Lock');
      expect(await within(pending, 150)).toBe('pending');
      await holder.query('COMMIT');
      expect((await pending).rows).toEqual([{ id: a.orgId }]);
    } finally {
      await end(waiter);
      await end(holder);
    }
  });

  it('(5) no over-locking: while org A is locked, a project insert and an audit insert of A and the lock of org B complete; an org rename of A blocks', async () => {
    const holder = await tenantTx(a.orgId);
    try {
      await holder.query(LOCK, [a.orgId]);

      const insertProject = async (): Promise<string> => {
        const c = await tenantTx(a.orgId);
        try {
          await c.query(
            `INSERT INTO projects (org_id, id, slug, name, gate_policy)
             VALUES ($1, $2, 'u7-extra', 'Extra', '{"schema_version":1,"on_inconclusive":"neutral"}')`,
            [a.orgId, newId()],
          );
          await c.query('COMMIT');
          return 'done';
        } finally {
          c.release();
        }
      };
      const insertAudit = async (): Promise<string> => {
        const c = await tenantTx(a.orgId);
        try {
          await c.query(
            `INSERT INTO audit_events (org_id, id, actor, action, target_type, target_id, details)
             VALUES ($1, $2, 'user:probe', 'project.created', 'project', $3, '{"slug":"u7-extra"}')`,
            [a.orgId, newId(), newId()],
          );
          await c.query('COMMIT');
          return 'done';
        } finally {
          c.release();
        }
      };
      const lockOther = async (): Promise<string> => {
        const c = await tenantTx(b.orgId);
        try {
          const r = await c.query(LOCK, [b.orgId]);
          await c.query('COMMIT');
          return r.rows.length === 1 ? 'done' : 'no row';
        } finally {
          c.release();
        }
      };
      expect(await within(insertProject(), 2000)).toBe('done');
      expect(await within(insertAudit(), 2000)).toBe('done');
      expect(await within(lockOther(), 2000)).toBe('done');

      // documented contention: the rename takes a conflicting row lock on the same row
      const rename = await tenantTx(a.orgId);
      await rename.query("SELECT set_config('lock_timeout', '10000', true)");
      const pending = rename.query("UPDATE orgs SET name = 'renamed' WHERE id = $1", [a.orgId]);
      expect(await blockedBy(pidOf(rename), pidOf(holder))).toContain(pidOf(holder));
      await holder.query('COMMIT');
      await pending;
      await end(rename);
    } finally {
      await end(holder);
    }
  });
});
