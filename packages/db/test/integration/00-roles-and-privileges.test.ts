import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import m1Snapshot from '../fixtures/privilege-matrix.json' with { type: 'json' };
import m2Snapshot from '../fixtures/privilege-matrix-m2.json' with { type: 'json' };
import { ALL_TABLES, createTestDatabase, pgError, seedOrg, TABLES } from '../harness/index.js';
import type { TableName } from '../harness/index.js';
import type { SeedIds, TestDb } from '../harness/index.js';
import { withTenant } from '../../src/tenant/with-tenant.js';

/**
 * Spec §8.3 "Role and privilege matrix". Every connection here is driftguard_app.
 * If this file fails, the other results are not meaningful (vitest does not order files; read this first).
 */
const TABLE_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
  'MAINTAIN',
] as const;

interface SnapshotRow {
  tableLevel: string[];
  updateColumns: string[];
}
/** Every tenant table: the nine from M1 spec §6 and the two from M2 spec §3.2 (M2b-1). */
const snapshot: Record<TableName, SnapshotRow> = {
  ...m1Snapshot,
  memberships: m2Snapshot.driftguard_app_tenant.memberships,
  audit_events: m2Snapshot.driftguard_app_tenant.audit_events,
};

let db: TestDb;
let pool: pg.Pool;
let a: SeedIds;

beforeAll(async () => {
  db = await createTestDatabase();
  pool = new pg.Pool({ connectionString: db.appUrl, max: 2 });
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

describe('the test connection is the restricted app role', () => {
  it('is driftguard_app: not superuser, not BYPASSRLS, no CREATEDB/CREATEROLE/REPLICATION', async () => {
    const { rows } = await pool.query<Record<string, unknown>>(
      `SELECT current_user AS who, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolcanlogin
       FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows).toEqual([
      {
        who: 'driftguard_app',
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        rolcanlogin: true,
      },
    ]);
  });

  it('is a member of no role (no inherited pg_write_all_data and the like)', async () => {
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = current_user)`,
    );
    expect(rows[0]?.n).toBe('0');
  });

  it('owns nothing: no relation, function, schema, type or database', async () => {
    const { rows } = await pool.query<{ kind: string; n: string }>(
      `WITH me AS (SELECT oid FROM pg_roles WHERE rolname = current_user)
       SELECT 'relation' AS kind, count(*) AS n FROM pg_class WHERE relowner = (SELECT oid FROM me)
       UNION ALL SELECT 'function', count(*) FROM pg_proc WHERE proowner = (SELECT oid FROM me)
       UNION ALL SELECT 'schema', count(*) FROM pg_namespace WHERE nspowner = (SELECT oid FROM me)
       UNION ALL SELECT 'type', count(*) FROM pg_type WHERE typowner = (SELECT oid FROM me)
       UNION ALL SELECT 'database', count(*) FROM pg_database WHERE datdba = (SELECT oid FROM me)`,
    );
    expect(rows.filter((r) => r.n !== '0')).toEqual([]);
  });

  it('has no CREATE on any schema or on the database', async () => {
    const schemas = await pool.query<{ nspname: string; can: boolean }>(
      `SELECT nspname, has_schema_privilege(current_user, nspname, 'CREATE') AS can
       FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'`,
    );
    expect(schemas.rows.length).toBeGreaterThan(0);
    expect(schemas.rows.filter((r) => r.can)).toEqual([]);
    const database = await pool.query<{ can: boolean }>(
      `SELECT has_database_privilege(current_user, current_database(), 'CREATE') AS can`,
    );
    expect(database.rows[0]?.can).toBe(false);
  });
});

describe('privilege matrix equals the committed snapshot (derived from spec §6)', () => {
  it.each(TABLES)('%s: table-level and column-level privileges', async (table) => {
    const expected = snapshot[table];

    const tableLevel = await pool.query<{ priv: string; can: boolean }>(
      `SELECT p AS priv, has_table_privilege(current_user, $1::regclass, p) AS can
       FROM unnest($2::text[]) AS p`,
      [`public.${table}`, [...TABLE_PRIVILEGES]],
    );
    expect(
      tableLevel.rows
        .filter((r) => r.can)
        .map((r) => r.priv)
        .sort(),
      `${table} table-level`,
    ).toEqual([...expected.tableLevel].sort());

    const columns = await pool.query<{ attname: string; priv: string; can: boolean }>(
      `SELECT a.attname, p AS priv, has_column_privilege(current_user, $1::regclass, a.attnum, p) AS can
       FROM pg_attribute a CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) AS p
       WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped`,
      [`public.${table}`],
    );
    const all = [...new Set(columns.rows.map((r) => r.attname))].sort();
    const effective = (priv: string): string[] =>
      columns.rows
        .filter((r) => r.priv === priv && r.can)
        .map((r) => r.attname)
        .sort();
    expect(all.length, `${table} has columns`).toBeGreaterThan(0);
    expect(effective('SELECT'), `${table} SELECT columns`).toEqual(all);
    expect(effective('INSERT'), `${table} INSERT columns`).toEqual(all);
    expect(effective('UPDATE'), `${table} UPDATE columns`).toEqual(
      [...expected.updateColumns].sort(),
    );
    expect(effective('REFERENCES'), `${table} REFERENCES columns`).toEqual([]);
  });

  it('public holds exactly the tenant and registered global tables; this snapshot covers the tenant ones', async () => {
    // The four auth_* tables are covered for BOTH roles by auth-role-and-privileges.test.ts (M2 spec §3.2).
    const { rows } = await pool.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p','v','m','f')`,
    );
    expect(rows.map((r) => r.relname).sort()).toEqual([...ALL_TABLES].sort());
    expect(
      Object.keys(snapshot)
        .filter((k) => !k.startsWith('_'))
        .sort(),
    ).toEqual([...TABLES].sort());
  });

  it('audit_events is INSERT/SELECT only: no UPDATE at table or column level, no DELETE, TRUNCATE (N24, spec §3.2)', async () => {
    const { rows } = await pool.query<{ priv: string; can: boolean }>(
      `SELECT p AS priv, has_table_privilege(current_user, 'public.audit_events'::regclass, p) AS can
       FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) AS p`,
    );
    expect(rows.filter((r) => r.can).map((r) => r.priv)).toEqual(['SELECT', 'INSERT']);
    const columns = await pool.query<{ attname: string }>(
      `SELECT a.attname FROM pg_attribute a WHERE a.attrelid = 'public.audit_events'::regclass AND a.attnum > 0
         AND NOT a.attisdropped AND has_column_privilege(current_user, 'public.audit_events'::regclass, a.attnum, 'UPDATE')`,
    );
    expect(columns.rows).toEqual([]);
  });
});

describe('privileges are enforced, not just listed', () => {
  beforeAll(async () => {
    a = await seedOrg(pool, 'a');
  });

  it.each(TABLES)('%s: DELETE and TRUNCATE fail with 42501', async (table) => {
    const t = sql.identifier(table);
    const del = await pgError(() =>
      withTenant(pool, a.orgId, (tx) => tx.execute(sql`DELETE FROM ${t} WHERE false`)),
    );
    expect(del?.code, `${table} DELETE`).toBe('42501');
    const trunc = await pgError(() =>
      withTenant(pool, a.orgId, (tx) => tx.execute(sql`TRUNCATE ${t}`)),
    );
    expect(trunc?.code, `${table} TRUNCATE`).toBe('42501');
  });

  it('RP3: content and manifest columns are not updatable; retired_at is', async () => {
    const denied: [string, ReturnType<typeof sql>][] = [
      ['cases.input', sql`UPDATE cases SET input = '{"x":1}'`],
      ['cases.content_hash', sql`UPDATE cases SET content_hash = 'x'`],
      ['cases.gate_mode', sql`UPDATE cases SET gate_mode = 'hard'`],
      ['agent_versions.config', sql`UPDATE agent_versions SET config = '{}'`],
      ['agent_versions.git_sha', sql`UPDATE agent_versions SET git_sha = 'x'`],
      ['run_attempts.case_id', sql`UPDATE run_attempts SET case_id = case_id`],
      ['run_attempts.run_id', sql`UPDATE run_attempts SET run_id = run_id`],
      ['run_attempts.repeat_index', sql`UPDATE run_attempts SET repeat_index = 1`],
      ['runs.suite_hash', sql`UPDATE runs SET suite_hash = 'x'`],
      ['runs.planned_attempts', sql`UPDATE runs SET planned_attempts = 99`],
      ['runs.engine_version', sql`UPDATE runs SET engine_version = 'x'`],
      ['results.score', sql`UPDATE results SET score = 0`],
      ['orgs.id', sql`UPDATE orgs SET id = id`],
      ['orgs.slug', sql`UPDATE orgs SET slug = 'x'`],
      ['projects.org_id', sql`UPDATE projects SET org_id = org_id`],
      ['projects.slug', sql`UPDATE projects SET slug = 'x'`],
    ];
    for (const [label, statement] of denied) {
      const error = await pgError(() => withTenant(pool, a.orgId, (tx) => tx.execute(statement)));
      expect(error?.code, label).toBe('42501');
      expect(error?.message, label).toMatch(/permission denied/);
    }

    const retired = await withTenant(pool, a.orgId, async (tx) => {
      const r = await tx.execute(sql`UPDATE cases SET retired_at = now() WHERE id = ${a.caseId}`);
      return r.rowCount;
    });
    expect(retired).toBe(1);
    const renamed = await withTenant(pool, a.orgId, async (tx) => {
      const r = await tx.execute(sql`UPDATE orgs SET name = 'renamed' WHERE id = ${a.orgId}`);
      return r.rowCount;
    });
    expect(renamed).toBe(1);
  });
});
