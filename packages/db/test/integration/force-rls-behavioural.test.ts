import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ALL_TABLES,
  M1_TABLES,
  TABLES,
  createTestDatabase,
  newId,
  pgError,
  seedOrg,
} from '../harness/index.js';
import type { SeedIds, TestDb } from '../harness/index.js';

/**
 * Spec §14: behavioural test for FORCE ROW LEVEL SECURITY. M1a checked it from the catalog only, because
 * FORCE changes behaviour solely for a table OWNER that is neither superuser nor BYPASSRLS.
 * Here the tables are owned by such a role (harness-made; spec §8.2 exception) and we prove:
 *   - with FORCE the owner is subject to the policy (no tenant: 0 rows; tenant A: only A; wrong org: rejected)
 *   - positive control: after NO FORCE the same owner sees every row, so the assertions can tell the difference.
 */
let db: TestDb;
let owner: pg.Pool;
let a: SeedIds;
let b: SeedIds;

beforeAll(async () => {
  db = await createTestDatabase();
  const app = new pg.Pool({ connectionString: db.appUrl, max: 2 });
  a = await seedOrg(app, 'a');
  b = await seedOrg(app, 'b');
  await app.end();
  const { url } = await db.makeNonBypassOwner();
  owner = new pg.Pool({ connectionString: url, max: 2 });
});
afterAll(async () => {
  await owner.end();
  await db.drop();
});

const total = async (table: string, orgId?: string): Promise<number> => {
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    if (orgId !== undefined)
      await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
    const res = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
    await client.query('ROLLBACK');
    return Number(res.rows[0]?.n);
  } finally {
    client.release();
  }
};

describe('the harness owner really is the kind of owner FORCE applies to', () => {
  it('is not superuser, does not bypass RLS, and owns every table', async () => {
    const role = await owner.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    const owned = await owner.query<{ n: string }>(
      "SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user",
    );
    expect(Number(owned.rows[0]?.n)).toBe(ALL_TABLES.length);
  });
});

describe('FORCE ROW LEVEL SECURITY binds the table owner', () => {
  it.each(TABLES)('%s: owner with no tenant sees 0 rows', async (table) => {
    expect(await total(table)).toBe(0);
  });

  it.each(M1_TABLES)('%s: owner with tenant A sees only A rows', async (table) => {
    expect(await total(table, a.orgId)).toBe(1);
    expect(await total(table, b.orgId)).toBe(1);
  });

  it('owner INSERT for another tenant is rejected by WITH CHECK (42501)', async () => {
    const err = await pgError(async () => {
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.org_id', $1, true)", [a.orgId]);
        await client.query(
          `INSERT INTO projects (org_id, id, slug, name, gate_policy) VALUES ($1, $2, 'x', 'x', '{}')`,
          [b.orgId, newId()],
        );
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });
    expect(err?.code).toBe('42501');
  });

  it('positive control: with NO FORCE the same owner bypasses RLS (so the assertions above can fail)', async () => {
    const client = await owner.connect();
    try {
      await client.query('ALTER TABLE projects NO FORCE ROW LEVEL SECURITY');
      expect(await total('projects')).toBe(2);
      await client.query('ALTER TABLE projects FORCE ROW LEVEL SECURITY');
      expect(await total('projects')).toBe(0);
    } finally {
      client.release();
    }
  });
});
