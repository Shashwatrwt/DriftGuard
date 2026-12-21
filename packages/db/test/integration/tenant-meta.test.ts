import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ALL_TABLES,
  createTestDatabase,
  GLOBAL_TABLE_NAMES,
  GLOBAL_TABLES,
  TABLES,
  TENANT_EXTRA_POLICIES,
  TENANT_GLOBAL_FKS,
} from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * Spec §8.3 "Tenant meta-tests": a future table that forgets tenancy fails CI. M2 (spec §3.1, N25) adds the
 * GLOBAL_TABLES registry: a table without org_id is allowed only if it is registered with a justification, and
 * every registered table is checked against its declaration.
 */
let db: TestDb;
let pool: pg.Pool;

const GLOBAL_NAMES: string[] = [...GLOBAL_TABLE_NAMES];
/** Names that the tenant rules do not apply to: the tenant root plus every registered global table. */
const NOT_TENANT_CHILD: string[] = ['orgs', ...GLOBAL_NAMES];

beforeAll(async () => {
  db = await createTestDatabase();
  pool = new pg.Pool({ connectionString: db.appUrl, max: 2 });
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

/** Every ordinary or partitioned table in public that has no (live) org_id column. */
async function tablesWithoutOrgId(p: pg.Pool): Promise<string[]> {
  const { rows } = await p.query<{ relname: string }>(
    `SELECT c.relname FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')
       AND NOT EXISTS (SELECT 1 FROM pg_attribute a
                       WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND a.attnum > 0 AND NOT a.attisdropped)`,
  );
  return rows.map((r) => r.relname).sort();
}

/** Of those, the ones that are neither the tenant root nor registered in GLOBAL_TABLES. */
const unregistered = (names: string[]): string[] =>
  names.filter((n) => !NOT_TENANT_CHILD.includes(n));

describe('tenant structure, from pg_catalog', () => {
  it('public contains exactly the known tables (register a new table in harness/tables.ts)', async () => {
    const { rows } = await pool.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p')`,
    );
    expect(rows.map((r) => r.relname).sort()).toEqual([...ALL_TABLES].sort());
  });

  it('TABLES and GLOBAL_TABLES are disjoint', () => {
    expect(GLOBAL_TABLE_NAMES.filter((n) => (TABLES as readonly string[]).includes(n))).toEqual([]);
  });

  it('every GLOBAL_TABLES entry carries a justification', () => {
    for (const [name, entry] of Object.entries(GLOBAL_TABLES)) {
      expect(entry.justification.trim().length, name).toBeGreaterThan(20);
    }
  });

  it('a table without org_id is the tenant root or registered in GLOBAL_TABLES, and no other', async () => {
    const without = await tablesWithoutOrgId(pool);
    expect(unregistered(without)).toEqual([]);
    // And the other direction: a registered table that has an org_id column is a stale registration.
    expect(without).toEqual([...NOT_TENANT_CHILD].sort());
  });

  it('every other table has org_id uuid NOT NULL and a primary key that starts with org_id', async () => {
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
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname <> ALL ($1::text[])`,
      [NOT_TENANT_CHILD],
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

  const DELETE_ACTION: Record<string, string> = {
    a: 'NO ACTION',
    r: 'RESTRICT',
    c: 'CASCADE',
    n: 'SET NULL',
    d: 'SET DEFAULT',
  };

  async function foreignKeys() {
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
    return rows;
  }

  const fkText = (fk: Awaited<ReturnType<typeof foreignKeys>>[number]): string =>
    `${fk.child_cols.join(',')}->${fk.parent}(${fk.parent_cols.join(',')}) ON DELETE ${DELETE_ACTION[fk.deltype] ?? fk.deltype}`;

  it('the tenant-to-global foreign keys are exactly the registered exemptions (memberships.user_id, single column, RESTRICT)', async () => {
    const toGlobal = (await foreignKeys()).filter(
      (fk) => !GLOBAL_NAMES.includes(fk.child) && GLOBAL_NAMES.includes(fk.parent),
    );
    const found: Record<string, string[]> = {};
    for (const fk of toGlobal) (found[fk.child] ??= []).push(fkText(fk));
    const registered = Object.fromEntries(
      Object.entries(TENANT_GLOBAL_FKS).map(([t, v]) => [t, [...v].sort()]),
    );
    for (const list of Object.values(found)) list.sort();
    expect(found).toEqual(registered);
    expect(registered).toEqual({ memberships: ['user_id->auth_users(id) ON DELETE RESTRICT'] });
  });

  it('every tenant FK is ON DELETE RESTRICT; every one except to orgs is composite with org_id first on both sides', async () => {
    const tenant = (await foreignKeys()).filter((fk) => !GLOBAL_NAMES.includes(fk.child));
    expect(tenant.length).toBeGreaterThan(0);
    for (const fk of tenant) {
      expect(fk.deltype, `${fk.conname} ON DELETE`).toBe('r');
      // The registered exemption (pinned above) has no org_id on the parent side.
      if (GLOBAL_NAMES.includes(fk.parent)) continue;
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

  it('every global table owns exactly the foreign keys it declares', async () => {
    const all = await foreignKeys();
    for (const [name, entry] of Object.entries(GLOBAL_TABLES)) {
      const owned = all
        .filter((fk) => fk.child === name)
        .map(
          (fk) =>
            `${fk.child_cols.join(',')}->${fk.parent}(${fk.parent_cols.join(',')}) ON DELETE ${DELETE_ACTION[fk.deltype] ?? fk.deltype}`,
        )
        .sort();
      expect(owned, name).toEqual([...entry.foreignKeys].sort());
    }
  });

  it('every tenant table has RLS enabled AND forced, and one tenant_isolation policy with USING and WITH CHECK', async () => {
    const flags = await pool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'`,
    );
    for (const r of flags.rows) {
      if (GLOBAL_NAMES.includes(r.relname)) continue;
      expect(r, r.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    }
    const allPolicies = await pool.query<{
      tablename: string;
      policyname: string;
      cmd: string;
      qual: string | null;
      with_check: string | null;
      permissive: string;
      roles: string[];
    }>(
      `SELECT tablename, policyname, cmd, qual, with_check, permissive, roles::text[] AS roles FROM pg_policies
       WHERE schemaname = 'public' AND tablename <> ALL ($1::text[])`,
      [GLOBAL_TABLE_NAMES],
    );
    // Every tenant table has tenant_isolation, and exactly the extra policies registered for it (and no others).
    for (const table of TABLES) {
      expect(
        allPolicies.rows
          .filter((p) => p.tablename === table)
          .map((p) => p.policyname)
          .sort(),
        `${table} policies`,
      ).toEqual(['tenant_isolation', ...(TENANT_EXTRA_POLICIES[table] ?? [])].sort());
    }
    expect([...new Set(allPolicies.rows.map((p) => p.tablename))].sort()).toEqual(
      [...TABLES].sort(),
    );
    const policies = { rows: allPolicies.rows.filter((p) => p.policyname === 'tenant_isolation') };
    for (const p of policies.rows) {
      expect(p.cmd, p.tablename).toBe('ALL');
      const column = p.tablename === 'orgs' ? 'id' : 'org_id';
      for (const expr of [p.qual, p.with_check]) {
        expect(expr, p.tablename).toMatch(new RegExp(`${column}\\s*=\\s*app_current_org\\(\\)`));
      }
    }
  });

  it('every global table has the RLS flags and policy names it declares', async () => {
    const flags = await pool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname = ANY ($1::text[])`,
      [GLOBAL_TABLE_NAMES],
    );
    expect(flags.rows).toHaveLength(GLOBAL_TABLE_NAMES.length);
    const policies = await pool.query<{ tablename: string; policyname: string }>(
      `SELECT tablename, policyname FROM pg_policies
       WHERE schemaname = 'public' AND tablename = ANY ($1::text[])`,
      [GLOBAL_TABLE_NAMES],
    );
    for (const [name, entry] of Object.entries(GLOBAL_TABLES)) {
      const on = entry.rls === 'forced';
      expect(
        flags.rows.find((r) => r.relname === name),
        name,
      ).toMatchObject({
        relrowsecurity: on,
        relforcerowsecurity: on,
      });
      expect(
        policies.rows
          .filter((p) => p.tablename === name)
          .map((p) => p.policyname)
          .sort(),
        `${name} policies`,
      ).toEqual([...entry.policies].sort());
    }
  });

  it('first_owner_guard is RESTRICTIVE, INSERT-only, for driftguard_app, and carries all four conditions', async () => {
    const { rows } = await pool.query<{
      permissive: string;
      cmd: string;
      roles: string[];
      qual: string | null;
      with_check: string | null;
    }>(
      `SELECT permissive, cmd, roles::text[] AS roles, qual, with_check FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'memberships' AND policyname = 'first_owner_guard'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      permissive: 'RESTRICTIVE',
      cmd: 'INSERT',
      roles: ['driftguard_app'],
      qual: null,
    });
    const check = rows[0]?.with_check ?? '';
    expect(check).toMatch(/role = 'owner'/);
    expect(check).toMatch(/user_id = app_current_user\(\)/);
    expect(check).toMatch(/created_at = now\(\)/);
    expect(check).toMatch(/NOT \(?EXISTS/i);
  });

  it.each(['app_current_org', 'app_current_user'])(
    '%s() is a STABLE SQL function returning uuid',
    async (name) => {
      const { rows } = await pool.query<{ provolatile: string; lang: string; ret: string }>(
        `SELECT provolatile, l.lanname AS lang, format_type(prorettype, NULL) AS ret
         FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
         WHERE proname = $1 AND pronamespace = 'public'::regnamespace`,
        [name],
      );
      expect(rows).toEqual([{ provolatile: 's', lang: 'sql', ret: 'uuid' }]);
    },
  );
});

/**
 * Canary (named owner-role exception: the app role cannot create tables). Proves the check above is not
 * vacuous: a table that has no org_id and is not registered is reported, so CI would fail for it.
 */
describe('canary: an unregistered table without org_id is caught', () => {
  it('reports zz_canary as an unregistered table without org_id', async () => {
    const canaryDb = await createTestDatabase();
    const owner = new pg.Pool({ connectionString: canaryDb.ownerUrl, max: 1 });
    try {
      expect(unregistered(await tablesWithoutOrgId(owner))).toEqual([]);
      await owner.query('CREATE TABLE zz_canary (id uuid PRIMARY KEY)');
      expect(unregistered(await tablesWithoutOrgId(owner))).toEqual(['zz_canary']);
    } finally {
      await owner.end();
      await canaryDb.drop();
    }
  });
});
