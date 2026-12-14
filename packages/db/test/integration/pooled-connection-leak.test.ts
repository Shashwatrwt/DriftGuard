import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, seedOrg, TABLES } from '../harness/index.js';
import type { SeedIds, TestDb } from '../harness/index.js';
import { withTenant } from '../../src/tenant/with-tenant.js';

/**
 * Spec §8.4: a connection returned to the pool carries no tenant context. Every case records
 * pg_backend_pid() and asserts the SAME physical connection was reused: a case that did not reuse one
 * would prove nothing and fails.
 */
let db: TestDb;
let a: SeedIds;
let b: SeedIds;
const pools: pg.Pool[] = [];

const makePool = (max: number): pg.Pool => {
  const pool = new pg.Pool({ connectionString: db.appUrl, max });
  pools.push(pool);
  return pool;
};

beforeAll(async () => {
  db = await createTestDatabase();
  const seeding = makePool(2);
  a = await seedOrg(seeding, 'a');
  b = await seedOrg(seeding, 'b');
});
afterAll(async () => {
  await Promise.all(pools.map((p) => p.end()));
  await db.drop();
});

interface Borrow {
  pid: number;
  setting: string | null;
  counts: Record<string, number>;
}

/** Borrow a connection with NO withTenant and report what it can see. */
async function bareBorrow(pool: pg.Pool): Promise<Borrow> {
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ pid: number; setting: string | null }>(
      `SELECT pg_backend_pid() AS pid, current_setting('app.org_id', true) AS setting`,
    );
    const counts: Record<string, number> = {};
    for (const table of TABLES) {
      counts[table] = Number(
        (await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n,
      );
    }
    return { pid: rows[0]?.pid ?? -1, setting: rows[0]?.setting ?? null, counts };
  } finally {
    client.release();
  }
}

const pidOf = (tx: Parameters<Parameters<typeof withTenant>[2]>[0]): Promise<number> =>
  tx
    .execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
    .then((r) => r.rows[0]?.pid ?? -1);

const expectClean = (borrow: Borrow, pid: number): void => {
  expect(borrow.pid, 'the same physical connection must be reused').toBe(pid);
  expect(
    borrow.setting === null || borrow.setting === '',
    `app.org_id was ${JSON.stringify(borrow.setting)}`,
  ).toBe(true);
  expect(
    Object.values(borrow.counts).every((n) => n === 0),
    JSON.stringify(borrow.counts),
  ).toBe(true);
};

describe('P1-P3: a released connection is clean', () => {
  it('P1 commit: tenant context is gone after COMMIT (and which empty value Postgres returns is pinned)', async ({
    annotate,
  }) => {
    const pool = makePool(1);
    const pid = await withTenant(pool, a.orgId, async (tx) => {
      await tx.execute(sql`UPDATE orgs SET name = 'p1' WHERE id = ${a.orgId}`);
      return pidOf(tx);
    });
    const borrow = await bareBorrow(pool);
    expectClean(borrow, pid);
    // V8 (spec §13): NULL or ''? Recorded so the answer is on the record, then pinned below.
    await annotate(
      `V8 observed: current_setting('app.org_id', true) after a transaction-local set = ${JSON.stringify(borrow.setting)}`,
    );
    expect(borrow.setting).toBe(PINNED_V8_VALUE);
  });

  it('P2 rollback on error: fn throws inside withTenant(A)', async () => {
    const pool = makePool(1);
    let pid = -1;
    await expect(
      withTenant(pool, a.orgId, async (tx) => {
        pid = await pidOf(tx);
        await tx.execute(sql`UPDATE orgs SET name = 'p2' WHERE id = ${a.orgId}`);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expectClean(await bareBorrow(pool), pid);
    const name = await withTenant(
      pool,
      a.orgId,
      async (tx) =>
        (await tx.execute<{ name: string }>(sql`SELECT name FROM orgs WHERE id = ${a.orgId}`))
          .rows[0]?.name,
    );
    expect(name, 'the failed transaction was rolled back').not.toBe('p2');
  });

  it('P3 aborted transaction: a failing statement (swallowed, then propagated) leaves a clean, usable connection', async () => {
    const pool = makePool(1);
    let pid = -1;
    // Variant 1: fn swallows the error; the transaction is in the aborted state at COMMIT.
    await withTenant(pool, a.orgId, async (tx) => {
      pid = await pidOf(tx);
      await tx.execute(sql`SELECT 1 / 0`).catch(() => undefined);
    }).catch(() => undefined);
    expectClean(await bareBorrow(pool), pid);

    // Variant 2: the error propagates.
    await expect(
      withTenant(pool, a.orgId, (tx) => tx.execute(sql`SELECT 1 / 0`)),
    ).rejects.toThrow();
    expectClean(await bareBorrow(pool), pid);

    // The connection still works afterwards, for the right tenant only.
    const seen = await withTenant(
      pool,
      b.orgId,
      async (tx) => (await tx.execute(sql`SELECT id FROM projects`)).rows,
    );
    expect(seen).toHaveLength(1);
  });
});

describe('P4: interleaving under concurrency', () => {
  it('a few hundred overlapping calls for orgs A and B only ever see their own tenant and rows', async () => {
    const pool = makePool(4);
    const rng = mulberry32(20261214);
    const calls = Array.from({ length: 300 }, (_, i) => ({
      org: i % 2 === 0 ? a : b,
      other: i % 2 === 0 ? b : a,
      delay: Math.floor(rng() * 8),
    }));

    const seen = await Promise.all(
      calls.map(({ org, other, delay }) =>
        withTenant(pool, org.orgId, async (tx) => {
          await sleep(delay);
          const setting = (
            await tx.execute<{ v: string }>(sql`SELECT current_setting('app.org_id') AS v`)
          ).rows[0]?.v;
          await tx.execute(sql`SELECT pg_sleep(${delay / 1000})`);
          const orgs = (
            await tx.execute<{ org_id: string }>(sql`SELECT org_id FROM projects`)
          ).rows.map((r) => r.org_id);
          const attempts = (
            await tx.execute<{ org_id: string }>(sql`SELECT org_id FROM run_attempts`)
          ).rows.map((r) => r.org_id);
          expect(setting).toBe(org.orgId);
          expect([...orgs, ...attempts].every((o) => o === org.orgId)).toBe(true);
          expect(orgs).not.toContain(other.orgId);
          return { pid: await pidOf(tx), org: org.orgId };
        }),
      ),
    );

    const orgsByPid = new Map<number, Set<string>>();
    for (const { pid, org } of seen) orgsByPid.set(pid, (orgsByPid.get(pid) ?? new Set()).add(org));
    expect(orgsByPid.size, 'more than one physical connection was used').toBeGreaterThan(1);
    expect(orgsByPid.size).toBeLessThanOrEqual(4);
    expect(
      [...orgsByPid.values()].some((s) => s.size === 2),
      'at least one connection served both orgs',
    ).toBe(true);
    expect(
      (await bareBorrow(pool)).setting === null || (await bareBorrow(pool)).setting === '',
    ).toBe(true);
  });
});

describe('P5: cross-switch on one connection', () => {
  it('withTenant(A) then withTenant(B) on the same connection sees only B', async () => {
    const pool = makePool(1);
    const first = await withTenant(pool, a.orgId, async (tx) => ({
      pid: await pidOf(tx),
      ids: (await tx.execute<{ id: string }>(sql`SELECT id FROM projects`)).rows.map((r) => r.id),
    }));
    const second = await withTenant(pool, b.orgId, async (tx) => ({
      pid: await pidOf(tx),
      ids: (await tx.execute<{ id: string }>(sql`SELECT id FROM projects`)).rows.map((r) => r.id),
      setting: (await tx.execute<{ v: string }>(sql`SELECT current_setting('app.org_id') AS v`))
        .rows[0]?.v,
    }));
    expect(second.pid).toBe(first.pid);
    expect(first.ids).toEqual([a.projectId]);
    expect(second.ids).toEqual([b.projectId]);
    expect(second.setting).toBe(b.orgId);
  });
});

describe('P6b: the failure the lint/source guard exists for', () => {
  it('a deliberate session-level SET leaks the tenant to the next borrower (DO NOT do this in src/)', async () => {
    const pool = makePool(1);
    const client = await pool.connect();
    const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await client.query(`SET app.org_id = '${a.orgId}'`); // session-level: the anti-pattern, tests only
    client.release();

    const borrow = await bareBorrow(pool);
    expect(borrow.pid, 'the same physical connection must be reused').toBe(rows[0]?.pid);
    expect(borrow.setting).toBe(a.orgId);
    expect(borrow.counts.projects, 'org A data is visible with no withTenant').toBe(1);
    // withTenant's transaction-local set_config(..., true) does not do this (P1-P5).
  });
});

/** Replaced by the observed value after the first green run; see the annotation printed by P1. */
const PINNED_V8_VALUE = '';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Small seeded PRNG so the interleaving test is reproducible. */
function mulberry32(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
