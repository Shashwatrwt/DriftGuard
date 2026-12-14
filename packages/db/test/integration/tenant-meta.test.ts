import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, TABLES } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/** Spec §8.3 "Tenant meta-tests": a future table that forgets tenancy fails CI. */
let db: TestDb;
let pool: pg.Pool;

beforeAll(async () => {
  db = await createTestDatabase();
  pool = new pg.Pool({ connectionString: db.appUrl, max: 2 });
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

describe('tenant structure, from pg_catalog', () => {
  it('public contains exactly the nine known tables (register a new table in harness/tables.ts)', async () => {
    const { rows } = await pool.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p')`,
    );
    expect(rows.map((r) => r.relname).sort()).toEqual([...TABLES].sort());
  });

  it('every table except orgs has org_id uuid NOT NULL and a primary key that starts with org_id', async () => {
    const { rows } = await pool.query<{
      relname: string;
      typ: string | null;
      notnull: boolean | null;
      first_pk: string | null;
    }>(
      `SELECT c.relname,
              format_type(a.atttypid, a.atttypmod) AS typ,
              a.attnotnull AS notnull,
              (SELECT pa.attname FROM pg_index i JOIN pg_attribute pa
                 ON pa.attrelid = i.indrelid AND pa.attnum = i.indkey[0]
               WHERE i.indrelid = c.oid AND i.indisprimary) AS first_pk
       FROM pg_class c
       LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname <> 'orgs'`,
    );
    expect(rows).toHaveLength(TABLES.length - 1);
    for (const r of rows) {
      expect(r, r.relname).toMatchObject({ typ: 'uuid', notnull: true, first_pk: 'org_id' });
    }
  });

  it('orgs has a uuid primary key id and no org_id column', async () => {
    const { rows } = await pool.query<{ attname: string; typ: string }>(
      `SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS typ
       FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
       WHERE i.indrelid = 'public.orgs'::regclass AND i.indisprimary`,
    );
    expect(rows).toEqual([{ attname: 'id', typ: 'uuid' }]);
    const orgId = await pool.query(
      `SELECT 1 FROM pg_attribute WHERE attrelid = 'public.orgs'::regclass AND attname = 'org_id'`,
    );
    expect(orgId.rowCount).toBe(0);
  });

  it('every FK is ON DELETE RESTRICT; every FK except to orgs is composite with org_id first on both sides', async () => {
    const { rows } = await pool.query<{
      conname: string;
      child: string;
      parent: string;
      deltype: string;
      child_cols: string[];
      parent_cols: string[];
    }>(
      `SELECT con.conname, c.relname AS child, p.relname AS parent, con.confdeltype AS deltype,
              ARRAY(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(n, ord)
                    JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n ORDER BY k.ord) AS child_cols,
              ARRAY(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY k(n, ord)
                    JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n ORDER BY k.ord) AS parent_cols
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid JOIN pg_class p ON p.oid = con.confrelid
       WHERE con.contype = 'f' AND c.relnamespace = 'public'::regnamespace`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const fk of rows) {
      expect(fk.deltype, `${fk.conname} ON DELETE`).toBe('r');
      if (fk.parent === 'orgs') {
        expect(fk, fk.conname).toMatchObject({ child_cols: ['org_id'], parent_cols: ['id'] });
      } else {
        expect(fk.child_cols[0], `${fk.conname} child side`).toBe('org_id');
        expect(fk.parent_cols[0], `${fk.conname} parent side`).toBe('org_id');
        expect(fk.child_cols, fk.conname).toHaveLength(2);
        expect(fk.parent_cols, fk.conname).toHaveLength(2);
      }
    }
  });

  it('every table has RLS enabled AND forced, and one tenant_isolation policy with USING and WITH CHECK', async () => {
    const flags = await pool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'`,
    );
    for (const r of flags.rows) {
      expect(r, r.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    }
    const policies = await pool.query<{
      tablename: string;
      policyname: string;
      cmd: string;
      qual: string | null;
      with_check: string | null;
    }>(
      `SELECT tablename, policyname, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public'`,
    );
    expect(policies.rows.map((p) => p.tablename).sort()).toEqual([...TABLES].sort());
    for (const p of policies.rows) {
      expect(p.policyname, p.tablename).toBe('tenant_isolation');
      expect(p.cmd, p.tablename).toBe('ALL');
      const column = p.tablename === 'orgs' ? 'id' : 'org_id';
      for (const expr of [p.qual, p.with_check]) {
        expect(expr, p.tablename).toMatch(new RegExp(`${column}\\s*=\\s*app_current_org\\(\\)`));
      }
    }
  });

  it('app_current_org() is a STABLE SQL function returning uuid', async () => {
    const { rows } = await pool.query<{ provolatile: string; lang: string; ret: string }>(
      `SELECT provolatile, l.lanname AS lang, format_type(prorettype, NULL) AS ret
       FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
       WHERE proname = 'app_current_org' AND pronamespace = 'public'::regnamespace`,
    );
    expect(rows).toEqual([{ provolatile: 's', lang: 'sql', ret: 'uuid' }]);
  });
});
