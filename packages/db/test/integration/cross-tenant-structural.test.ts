import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  copyRow,
  createTestDatabase,
  GLOBAL_TABLE_NAMES,
  M1_TABLES,
  pgError,
  seedOrg,
} from '../harness/index.js';
import type { M1TableName, SeedIds, TestDb } from '../harness/index.js';
import { withTenant } from '../../src/tenant/with-tenant.js';

/**
 * Spec §8.3 "Cross-tenant, structural": for every FK edge (discovered from the catalog), a child row in
 * org B that points at a parent row in org A is rejected by the composite FK (SQLSTATE 23503).
 * FK checks bypass RLS (V3), so this is the structural layer working on its own.
 */
let db: TestDb;
let pool: pg.Pool;
let a: SeedIds;
let b: SeedIds;

interface Edge {
  conname: string;
  child: Exclude<M1TableName, 'orgs'>;
  parent: Exclude<M1TableName, 'orgs'>;
  fkColumn: string;
}

beforeAll(async () => {
  db = await createTestDatabase();
  pool = new pg.Pool({ connectionString: db.appUrl, max: 2 });
  a = await seedOrg(pool, 'a');
  b = await seedOrg(pool, 'b');
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

async function edges(): Promise<Edge[]> {
  const { rows } = await pool.query<{
    conname: string;
    child: string;
    parent: string;
    cols: string[];
  }>(
    `SELECT con.conname, c.relname AS child, p.relname AS parent,
            ARRAY(SELECT a.attname::text FROM unnest(con.conkey) n JOIN pg_attribute a
                  ON a.attrelid = con.conrelid AND a.attnum = n WHERE a.attname <> 'org_id') AS cols
     FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_class p ON p.oid = con.confrelid
     WHERE con.contype = 'f' AND c.relnamespace = 'public'::regnamespace AND p.relname <> 'orgs'
       AND c.relname <> ALL ($1::text[])  -- registered global tables have no org_id (GLOBAL_TABLES)
       AND p.relname <> ALL ($1::text[])  -- tenant-to-global FKs (memberships.user_id) have no org_id pair:
                                          -- pinned by tenant-meta.test.ts (TENANT_GLOBAL_FKS), not composite edges
     ORDER BY 2, 1`,
    [GLOBAL_TABLE_NAMES],
  );
  return rows.map((r) => {
    expect(r.cols, r.conname).toHaveLength(1);
    return {
      conname: r.conname,
      child: r.child as Edge['child'],
      parent: r.parent as Edge['parent'],
      fkColumn: r.cols[0] ?? '',
    };
  });
}

describe('fixtures', () => {
  it('seed one valid row in every table for each org (so every edge below is testable)', async () => {
    for (const org of [a, b]) {
      for (const table of M1_TABLES) {
        const rows = await withTenant(
          pool,
          org.orgId,
          async (tx) => (await tx.execute(sql`SELECT 1 FROM ${sql.identifier(table)}`)).rows,
        );
        expect(rows.length, `${table} for ${org.orgId}`).toBe(1);
      }
    }
  });
});

describe('cross-tenant references are rejected by the composite foreign keys', () => {
  it('the schema has exactly the ten expected non-org FK edges (spec §3.A)', async () => {
    const found = (await edges()).map((e) => `${e.child}.${e.fkColumn}->${e.parent}`).sort();
    expect(found).toEqual(
      [
        'agent_versions.agent_id->agents',
        'agents.project_id->projects',
        'cases.dataset_id->datasets',
        'datasets.project_id->projects',
        'results.attempt_id->run_attempts',
        'run_attempts.case_id->cases',
        'run_attempts.run_id->runs',
        'runs.agent_version_id->agent_versions',
        'runs.dataset_id->datasets',
        'runs.project_id->projects',
      ].sort(),
    );
  });

  it('every edge: org B child -> org A parent fails with 23503 on that very constraint', async () => {
    for (const edge of await edges()) {
      const parentIdInA = await withTenant(pool, a.orgId, async (tx) => {
        const r = await tx.execute<{ id: string }>(
          sql`SELECT id FROM ${sql.identifier(edge.parent)} LIMIT 1`,
        );
        return r.rows[0]?.id;
      });
      expect(parentIdInA, `${edge.parent} row in A`).toBeDefined();

      const error = await pgError(() =>
        withTenant(pool, b.orgId, (tx) =>
          copyRow(tx, edge.child, { [edge.fkColumn]: parentIdInA }),
        ),
      );
      expect(error?.code, edge.conname).toBe('23503');
      expect(error?.constraint, edge.conname).toBe(edge.conname);
    }
  });
});
