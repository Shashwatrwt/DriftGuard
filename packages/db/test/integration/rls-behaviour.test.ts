import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createTestDatabase,
  M1_TABLES,
  newId,
  pgError,
  seedOrg,
  TABLES,
} from '../harness/index.js';
import type { SeedIds, TestDb } from '../harness/index.js';
import { withTenant } from '../../src/tenant/with-tenant.js';

/** Spec §8.3 "RLS behaviour". All as driftguard_app. */
let db: TestDb;
let pool: pg.Pool;
let a: SeedIds;
let b: SeedIds;

beforeAll(async () => {
  db = await createTestDatabase();
  pool = new pg.Pool({ connectionString: db.appUrl, max: 4 });
  a = await seedOrg(pool, 'a');
  b = await seedOrg(pool, 'b');
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

const count = async (client: pg.PoolClient | pg.Pool, table: string): Promise<number> =>
  Number((await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n);

describe('fail closed', () => {
  it.each(TABLES)('%s: no tenant set returns 0 rows and no error', async (table) => {
    expect(await count(pool, table)).toBe(0);
  });

  it('tenant set to the empty string returns 0 rows (NULLIF path)', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.org_id', '', true)");
      for (const table of TABLES) expect(await count(client, table), table).toBe(0);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('tenant set to a non-uuid string errors (22P02) instead of returning rows', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.org_id', 'not-a-uuid', true)");
      const error = await pgError(() => client.query('SELECT count(*) FROM projects'));
      expect(error?.code).toBe('22P02');
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('withTenant rejects a non-uuid orgId before touching the database', async () => {
    await expect(
      withTenant(pool, "x'; DROP TABLE orgs; --", () => Promise.resolve(1)),
    ).rejects.toThrow(TypeError);
  });
});

describe('isolation', () => {
  // seedOrg seeds the nine M1 tables; memberships and audit_events have their own isolation test (N02).
  it.each(M1_TABLES)('%s: org A sees only A rows, org B only B rows', async (table) => {
    for (const org of [a, b]) {
      const column = table === 'orgs' ? 'id' : 'org_id';
      const { total, own } = await withTenant(pool, org.orgId, async (tx) => {
        const r = await tx.execute<{ total: string; own: string }>(
          sql`SELECT count(*) AS total, count(*) FILTER (WHERE ${sql.identifier(column)} = ${org.orgId}) AS own
              FROM ${sql.identifier(table)}`,
        );
        return { total: r.rows[0]?.total, own: r.rows[0]?.own };
      });
      expect(total, `${table} ${org.orgId}`).toBe('1');
      expect(own, `${table} ${org.orgId}`).toBe('1');
    }
  });

  it("A cannot read B's row by primary key", async () => {
    const rows = await withTenant(
      pool,
      a.orgId,
      async (tx) => (await tx.execute(sql`SELECT 1 FROM projects WHERE id = ${b.projectId}`)).rows,
    );
    expect(rows).toHaveLength(0);
  });

  it("A's UPDATE of B's row matches 0 rows and B's row is unchanged", async () => {
    const updated = await withTenant(
      pool,
      a.orgId,
      async (tx) =>
        (await tx.execute(sql`UPDATE projects SET name = 'hijacked' WHERE id = ${b.projectId}`))
          .rowCount,
    );
    expect(updated).toBe(0);
    const name = await withTenant(
      pool,
      b.orgId,
      async (tx) =>
        (
          await tx.execute<{ name: string }>(
            sql`SELECT name FROM projects WHERE id = ${b.projectId}`,
          )
        ).rows[0]?.name,
    );
    expect(name).toBe('Project');
  });
});

describe('WITH CHECK and column privileges', () => {
  it("INSERT with another org's org_id is rejected by RLS WITH CHECK (42501)", async () => {
    const error = await pgError(() =>
      withTenant(pool, a.orgId, (tx) =>
        tx.execute(sql`INSERT INTO projects (org_id, id, slug, name, gate_policy)
          VALUES (${b.orgId}, ${newId()}, 'evil', 'Evil', '{"schema_version":1,"on_inconclusive":"neutral"}')`),
      ),
    );
    expect(error?.code).toBe('42501');
    expect(error?.message).toMatch(/row-level security/);
  });

  it('INSERT with no tenant set is rejected (default-deny)', async () => {
    const error = await pgError(() =>
      pool.query(
        `INSERT INTO projects (org_id, id, slug, name, gate_policy) VALUES ($1, $2, 'x', 'X', '{}')`,
        [a.orgId, newId()],
      ),
    );
    expect(error?.code).toBe('42501');
    expect(error?.message).toMatch(/row-level security/);
  });

  it('UPDATE that moves a row to another org is rejected (r4: by privilege, org_id is not updatable)', async () => {
    const error = await pgError(() =>
      withTenant(pool, a.orgId, (tx) =>
        tx.execute(sql`UPDATE projects SET org_id = ${b.orgId} WHERE id = ${a.projectId}`),
      ),
    );
    expect(error?.code).toBe('42501');
    expect(error?.message).toMatch(/permission denied/);
  });
});

describe('org bootstrap path (spec §6)', () => {
  it('a brand-new org id can create its own orgs row', async () => {
    const id = newId();
    const inserted = await withTenant(
      pool,
      id,
      async (tx) =>
        (
          await tx.execute(
            sql`INSERT INTO orgs (id, slug, name) VALUES (${id}, ${`new-${id}`}, 'New')`,
          )
        ).rowCount,
    );
    expect(inserted).toBe(1);
  });

  it('creating an orgs row whose id differs from the tenant fails (42501)', async () => {
    const error = await pgError(() =>
      withTenant(pool, newId(), (tx) =>
        tx.execute(
          sql`INSERT INTO orgs (id, slug, name) VALUES (${newId()}, ${`mismatch-${newId()}`}, 'Mismatch')`,
        ),
      ),
    );
    expect(error?.code).toBe('42501');
    expect(error?.message).toMatch(/row-level security/);
  });

  it('re-using an existing org id or slug is rejected by uniqueness (23505), without reading the other org', async () => {
    const samePk = await pgError(() =>
      withTenant(pool, a.orgId, (tx) =>
        tx.execute(sql`INSERT INTO orgs (id, slug, name) VALUES (${a.orgId}, 'other', 'Dup')`),
      ),
    );
    expect(samePk?.code).toBe('23505');
    const id = newId();
    const sameSlug = await pgError(() =>
      withTenant(pool, id, (tx) =>
        tx.execute(sql`INSERT INTO orgs (id, slug, name) VALUES (${id}, 'org-a', 'Dup slug')`),
      ),
    );
    expect(sameSlug?.code).toBe('23505');
  });
});
