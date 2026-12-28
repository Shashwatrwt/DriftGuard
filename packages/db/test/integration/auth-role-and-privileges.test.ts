import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import snapshot from '../fixtures/privilege-matrix-m2.json' with { type: 'json' };
import {
  createTestDatabase,
  GLOBAL_TABLE_NAMES,
  newId,
  pgError,
  TABLES,
} from '../harness/index.js';
import type { TestDb } from '../harness/index.js';
import { withTenant } from '../../src/tenant/with-tenant.js';

/**
 * M2 spec §3.2 / N02 (privilege part) / U8 (table level). Requirements, not derived from the migration:
 *  - driftguard_app has NO privilege on auth_sessions, auth_accounts, auth_verifications (and, until M2c, none on
 *    auth_users): a tenant-code bug must not reach plaintext session tokens or password hashes;
 *  - driftguard_auth has exactly the §3.2 privileges on the four auth tables and NONE on any tenant table;
 *  - auth_users has RLS with a policy for the auth role only.
 * Each connection below is the role named by its variable. The owner role is used only where marked.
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
const COLUMN_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] as const;
const AUTH_TABLES: string[] = [...GLOBAL_TABLE_NAMES];

let db: TestDb;
let appPool: pg.Pool;
let authPool: pg.Pool;
let ownerPool: pg.Pool;

beforeAll(async () => {
  db = await createTestDatabase();
  appPool = new pg.Pool({ connectionString: db.appUrl, max: 2 });
  authPool = new pg.Pool({ connectionString: db.authUrl, max: 2 });
  ownerPool = new pg.Pool({ connectionString: db.ownerUrl, max: 1 });
});
afterAll(async () => {
  await Promise.all([appPool.end(), authPool.end(), ownerPool.end()]);
  await db.drop();
});

/** What the pool's own role holds on `table`: table-level privileges, and per-column effective privileges. */
async function held(pool: pg.Pool, table: string) {
  const tableLevel = await pool.query<{ priv: string; can: boolean }>(
    `SELECT p AS priv, has_table_privilege(current_user, $1::regclass, p) AS can FROM unnest($2::text[]) AS p`,
    [`public.${table}`, [...TABLE_PRIVILEGES]],
  );
  const columns = await pool.query<{ attname: string; priv: string; can: boolean }>(
    `SELECT a.attname, p AS priv, has_column_privilege(current_user, $1::regclass, a.attnum, p) AS can
     FROM pg_attribute a CROSS JOIN unnest($2::text[]) AS p
     WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped`,
    [`public.${table}`, [...COLUMN_PRIVILEGES]],
  );
  const all = [...new Set(columns.rows.map((r) => r.attname))].sort();
  const effective = (priv: string): string[] =>
    columns.rows
      .filter((r) => r.priv === priv && r.can)
      .map((r) => r.attname)
      .sort();
  return {
    tableLevel: tableLevel.rows
      .filter((r) => r.can)
      .map((r) => r.priv)
      .sort(),
    all,
    effective,
  };
}

/** Every relation in public that is not a registered auth table: the tenant tables, and any future one. */
async function tenantRelations(): Promise<string[]> {
  const { rows } = await appPool.query<{ relname: string }>(
    `SELECT relname FROM pg_class
     WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p','v','m','f') AND relname <> ALL ($1::text[])`,
    [AUTH_TABLES],
  );
  return rows.map((r) => r.relname).sort();
}

describe('the auth connection is the restricted identity role', () => {
  it('is driftguard_auth: not superuser, not BYPASSRLS, no CREATEDB/CREATEROLE/REPLICATION', async () => {
    const { rows } = await authPool.query<Record<string, unknown>>(
      `SELECT current_user AS who, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolcanlogin
       FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows).toEqual([
      {
        who: 'driftguard_auth',
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        rolcanlogin: true,
      },
    ]);
  });

  it('is a member of no role, and owns no relation, function, schema, type or database', async () => {
    const members = await authPool.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = current_user)`,
    );
    expect(members.rows[0]?.n).toBe('0');
    const owned = await authPool.query<{ kind: string; n: string }>(
      `WITH me AS (SELECT oid FROM pg_roles WHERE rolname = current_user)
       SELECT 'relation' AS kind, count(*) AS n FROM pg_class WHERE relowner = (SELECT oid FROM me)
       UNION ALL SELECT 'function', count(*) FROM pg_proc WHERE proowner = (SELECT oid FROM me)
       UNION ALL SELECT 'schema', count(*) FROM pg_namespace WHERE nspowner = (SELECT oid FROM me)
       UNION ALL SELECT 'type', count(*) FROM pg_type WHERE typowner = (SELECT oid FROM me)
       UNION ALL SELECT 'database', count(*) FROM pg_database WHERE datdba = (SELECT oid FROM me)`,
    );
    expect(owned.rows.filter((r) => r.n !== '0')).toEqual([]);
  });

  it('has no CREATE on any schema or on the database', async () => {
    const schemas = await authPool.query<{ nspname: string; can: boolean }>(
      `SELECT nspname, has_schema_privilege(current_user, nspname, 'CREATE') AS can
       FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'`,
    );
    expect(schemas.rows.length).toBeGreaterThan(0);
    expect(schemas.rows.filter((r) => r.can)).toEqual([]);
    const database = await authPool.query<{ can: boolean }>(
      `SELECT has_database_privilege(current_user, current_database(), 'CREATE') AS can`,
    );
    expect(database.rows[0]?.can).toBe(false);
  });
});

describe('privileges equal the committed snapshot (derived from M2 spec §3.2)', () => {
  it('the snapshot covers exactly the registered auth tables, and they exist', async () => {
    expect(Object.keys(snapshot.driftguard_auth).sort()).toEqual([...AUTH_TABLES].sort());
    expect(Object.keys(snapshot.driftguard_app).sort()).toEqual([...AUTH_TABLES].sort());
    const { rows } = await ownerPool.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY ($1::text[])`,
      [AUTH_TABLES],
    );
    expect(rows.map((r) => r.relname).sort()).toEqual([...AUTH_TABLES].sort());
  });

  it.each(GLOBAL_TABLE_NAMES)(
    '%s, driftguard_app: exactly the snapshot (no table-level privilege; column SELECT only where the snapshot says so)',
    async (table) => {
      const row = snapshot.driftguard_app[table];
      const h = await held(appPool, table);
      expect(h.tableLevel, `${table} table-level`).toEqual([...row.tableLevel]);
      expect(h.tableLevel, `${table} table-level`).toEqual([]);
      expect(h.all.length, `${table} has columns`).toBeGreaterThan(0);
      for (const priv of COLUMN_PRIVILEGES) {
        const want = priv === 'SELECT' ? [...row.selectColumns].sort() : [];
        expect(h.effective(priv), `${table} ${priv} columns`).toEqual(want);
      }
    },
  );

  it.each(GLOBAL_TABLE_NAMES)(
    '%s, driftguard_auth: exactly the snapshot privileges (table level, plus column-level UPDATE from migration 0007)',
    async (table) => {
      const row = snapshot.driftguard_auth[table];
      const expected = [...row.tableLevel].sort();
      const updateColumns = [...row.updateColumns].sort();
      const h = await held(authPool, table);
      expect(h.tableLevel, `${table} table-level`).toEqual(expected);
      for (const priv of COLUMN_PRIVILEGES) {
        // A table-level grant implies every column. UPDATE may instead be granted per column (probe U8).
        const want = expected.includes(priv) ? h.all : priv === 'UPDATE' ? updateColumns : [];
        expect(h.effective(priv), `${table} ${priv} columns`).toEqual(want);
      }
    },
  );

  it('driftguard_auth: no privilege of any kind on any tenant table, or on any table that is not an auth table', async () => {
    const relations = await tenantRelations();
    expect(relations).toEqual([...TABLES].sort());
    for (const table of relations) {
      const h = await held(authPool, table);
      expect(h.tableLevel, `${table} table-level`).toEqual([]);
      for (const priv of COLUMN_PRIVILEGES) {
        expect(h.effective(priv), `${table} ${priv} columns`).toEqual([]);
      }
    }
  });
});

describe('N02 negatives: privileges are enforced, not just listed', () => {
  it.each(GLOBAL_TABLE_NAMES)(
    'driftguard_app: SELECT (all columns), INSERT, UPDATE and DELETE on %s fail with 42501',
    async (table) => {
      const t = `"${table}"`;
      // `SELECT count(*)` needs a privilege on SOME column, so it would succeed on auth_users since migration 0013
      // (column SELECT on id, name, email). `SELECT *` needs every column and still fails there.
      for (const [what, statement] of [
        ['SELECT', `SELECT * FROM ${t}`],
        ['INSERT', `INSERT INTO ${t} DEFAULT VALUES`],
        ['UPDATE', `UPDATE ${t} SET id = id WHERE false`],
        ['DELETE', `DELETE FROM ${t} WHERE false`],
      ] as const) {
        const error = await pgError(() => appPool.query(statement));
        expect(error?.code, `${table} ${what}`).toBe('42501');
      }
    },
  );

  it('driftguard_app cannot read session tokens, password hashes or verification values, with or without a tenant set', async () => {
    const targets = [
      'SELECT token FROM auth_sessions',
      'SELECT password FROM auth_accounts',
      'SELECT access_token, refresh_token, id_token FROM auth_accounts',
      'SELECT value FROM auth_verifications',
      // auth_users: id, name and email are readable since migration 0013 (see auth-users-co-member.test.ts); the rest is not.
      'SELECT email_verified FROM auth_users',
      'SELECT image FROM auth_users',
      'SELECT created_at, updated_at FROM auth_users',
    ];
    for (const statement of targets) {
      const bare = await pgError(() => appPool.query(statement));
      expect(bare?.code, statement).toBe('42501');
      const tenant = await pgError(() =>
        withTenant(appPool, newId(), (tx) => tx.execute(sql.raw(statement))),
      );
      expect(tenant?.code, `${statement} (tenant set)`).toBe('42501');
    }
  });

  it.each(TABLES)(
    'driftguard_auth: SELECT, INSERT, DELETE and TRUNCATE on tenant table %s fail with 42501',
    async (table) => {
      const t = `"${table}"`;
      for (const [what, statement] of [
        ['SELECT', `SELECT count(*) FROM ${t}`],
        ['INSERT', `INSERT INTO ${t} DEFAULT VALUES`],
        ['DELETE', `DELETE FROM ${t} WHERE false`],
        ['TRUNCATE', `TRUNCATE ${t}`],
      ] as const) {
        const error = await pgError(() => authPool.query(statement));
        expect(error?.code, `${table} ${what}`).toBe('42501');
      }
    },
  );

  it('driftguard_auth: setting a tenant id (app.org_id) on its connection grants nothing', async () => {
    const error = await pgError(() =>
      withTenant(authPool, newId(), (tx) => tx.execute(sql`SELECT count(*) FROM orgs`)),
    );
    expect(error?.code).toBe('42501');
  });

  it.each(GLOBAL_TABLE_NAMES)('driftguard_auth: TRUNCATE %s fails with 42501', async (table) => {
    const error = await pgError(() => authPool.query(`TRUNCATE "${table}"`));
    expect(error?.code).toBe('42501');
  });

  it.each(['auth_users', 'auth_accounts'])(
    'driftguard_auth: DELETE FROM %s fails with 42501 (only the owner role removes users)',
    async (table) => {
      const error = await pgError(() => authPool.query(`DELETE FROM "${table}" WHERE false`));
      expect(error?.code).toBe('42501');
    },
  );
});

describe('U8 (table level): what Better Auth needs works as driftguard_auth', () => {
  const userId = newId();
  const accountId = newId();
  const sessionId = newId();
  const verificationId = newId();
  const email = `u-${userId}@example.test`;

  it('inserts and reads back a user, an account, a session and a verification (uuid v7 ids)', async () => {
    await authPool.query('INSERT INTO auth_users (id, name, email) VALUES ($1, $2, $3)', [
      userId,
      'Test User',
      email,
    ]);
    await authPool.query(
      `INSERT INTO auth_accounts (id, account_id, provider_id, user_id, password, updated_at)
       VALUES ($1, $2, 'credential', $3, 'placeholder-not-a-real-hash', now())`,
      [accountId, userId, userId],
    );
    await authPool.query(
      `INSERT INTO auth_sessions (id, expires_at, token, updated_at, user_id)
       VALUES ($1, now() + interval '1 day', $2, now(), $3)`,
      [sessionId, `tok-${sessionId}`, userId],
    );
    await authPool.query(
      `INSERT INTO auth_verifications (id, identifier, value, expires_at)
       VALUES ($1, $2, 'placeholder-token', now() + interval '1 hour')`,
      [verificationId, email],
    );
    const user = await authPool.query<{ id: string; email_verified: boolean }>(
      'SELECT id::text AS id, email_verified FROM auth_users WHERE id = $1',
      [userId],
    );
    expect(user.rows).toEqual([{ id: userId, email_verified: false }]);
    expect(userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
    for (const [table, id] of [
      ['auth_accounts', accountId],
      ['auth_sessions', sessionId],
      ['auth_verifications', verificationId],
    ] as const) {
      const r = await authPool.query(`SELECT 1 FROM "${table}" WHERE id = $1`, [id]);
      expect(r.rowCount, table).toBe(1);
    }
  });

  it('updates all four tables, through the columns the grants allow', async () => {
    const updates: [string, string, string][] = [
      ['auth_users', 'email_verified = true, updated_at = now()', userId],
      ['auth_accounts', `scope = 'x'`, accountId],
      ['auth_sessions', `expires_at = now() + interval '2 days', updated_at = now()`, sessionId],
      ['auth_verifications', `value = 'rotated'`, verificationId],
    ];
    for (const [table, set, id] of updates) {
      const r = await authPool.query(`UPDATE "${table}" SET ${set} WHERE id = $1`, [id]);
      expect(r.rowCount, table).toBe(1);
    }
  });

  it('column-level UPDATE is enforced: users and sessions cannot be changed outside the granted columns (42501)', async () => {
    const forbidden: [string, string][] = [
      ['auth_users', `email = 'taken-over@example.test'`],
      ['auth_users', `name = 'x'`],
      ['auth_users', `id = id`],
      ['auth_sessions', `token = 'stolen'`],
      ['auth_sessions', `user_id = user_id`],
      ['auth_sessions', `user_agent = 'ua'`],
    ];
    for (const [table, set] of forbidden) {
      const error = await pgError(() => authPool.query(`UPDATE "${table}" SET ${set} WHERE false`));
      expect(error?.code, `${table} SET ${set}`).toBe('42501');
    }
  });

  it('SELECT ... FOR UPDATE still works on the narrowed tables (needs UPDATE on at least one column)', async () => {
    for (const table of ['auth_users', 'auth_sessions']) {
      const r = await authPool.query(`SELECT id FROM "${table}" WHERE false FOR UPDATE`);
      expect(r.rowCount, table).toBe(0);
    }
  });

  it('rejects a second user with the same email (unique), and a session for a missing user (FK)', async () => {
    const dup = await pgError(() =>
      authPool.query('INSERT INTO auth_users (id, name, email) VALUES ($1, $2, $3)', [
        newId(),
        'Other',
        email,
      ]),
    );
    expect(dup).toMatchObject({ code: '23505', constraint: 'auth_users_email_unique' });
    const orphan = await pgError(() =>
      authPool.query(
        `INSERT INTO auth_sessions (id, expires_at, token, updated_at, user_id)
         VALUES ($1, now(), $2, now(), $3)`,
        [newId(), 'tok-orphan', newId()],
      ),
    );
    expect(orphan).toMatchObject({
      code: '23503',
      constraint: 'auth_sessions_user_id_auth_users_id_fk',
    });
  });

  it('stores timestamps with a time zone', async () => {
    const { rows } = await authPool.query<{ typ: string }>(
      `SELECT DISTINCT format_type(a.atttypid, a.atttypmod) AS typ
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY ($1::text[])
         AND a.attname ~ '(_at)$' AND a.attnum > 0 AND NOT a.attisdropped`,
      [AUTH_TABLES],
    );
    expect(rows).toEqual([{ typ: 'timestamp with time zone' }]);
  });

  it('deletes sessions and verifications', async () => {
    const s = await authPool.query('DELETE FROM auth_sessions WHERE id = $1', [sessionId]);
    expect(s.rowCount).toBe(1);
    const v = await authPool.query('DELETE FROM auth_verifications WHERE id = $1', [
      verificationId,
    ]);
    expect(v.rowCount).toBe(1);
  });

  it('owner-role exception: deleting a user cascades to their sessions and accounts', async () => {
    const extraSession = newId();
    await authPool.query(
      `INSERT INTO auth_sessions (id, expires_at, token, updated_at, user_id)
       VALUES ($1, now() + interval '1 day', $2, now(), $3)`,
      [extraSession, `tok-${extraSession}`, userId],
    );
    await ownerPool.query('DELETE FROM auth_users WHERE id = $1', [userId]);
    for (const table of ['auth_sessions', 'auth_accounts']) {
      const r = await ownerPool.query(`SELECT 1 FROM "${table}" WHERE user_id = $1`, [userId]);
      expect(r.rowCount, table).toBe(0);
    }
  });
});

describe('RLS on auth_users (spec §3.1, §4.6): forced, one policy per role', () => {
  it('is enabled and forced; auth_role_all is unchanged and the co-member policy is for driftguard_app only (migration 0013)', async () => {
    const flags = await ownerPool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.auth_users'::regclass`,
    );
    expect(flags.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const policies = await ownerPool.query<{
      policyname: string;
      permissive: string;
      roles: string[];
      cmd: string;
      qual: string | null;
      with_check: string | null;
    }>(
      `SELECT policyname, permissive, roles::text[] AS roles, cmd, qual, with_check
       FROM pg_policies WHERE schemaname = 'public' AND tablename = 'auth_users' ORDER BY policyname`,
    );
    expect(policies.rows.map((p) => p.policyname)).toEqual([
      'auth_role_all',
      'auth_users_co_member',
    ]);
    const [authAll, coMember] = policies.rows;
    // Better Auth's connection role: byte-identical to M2a-1 (0006).
    expect(authAll).toEqual({
      policyname: 'auth_role_all',
      permissive: 'PERMISSIVE',
      roles: ['driftguard_auth'],
      cmd: 'ALL',
      qual: 'true',
      with_check: 'true',
    });
    // The app role's policy: SELECT only, current org only, active members only (spec §4.6).
    expect(coMember).toMatchObject({
      permissive: 'PERMISSIVE',
      roles: ['driftguard_app'],
      cmd: 'SELECT',
      with_check: null,
    });
    const qual = (coMember?.qual ?? '').replace(/\s+/g, ' ');
    expect(qual).toContain('m.user_id = auth_users.id');
    expect(qual).toContain('m.org_id = app_current_org()');
    expect(qual).toContain('m.removed_at IS NULL');
  });

  it('fails closed for the app role: with the column grant but no tenant set, a user row exists and is invisible', async () => {
    const id = newId();
    await authPool.query('INSERT INTO auth_users (id, name, email) VALUES ($1, $2, $3)', [
      id,
      'Visible To Auth Only',
      `rls-${id}@example.test`,
    ]);
    const seenByAuth = await authPool.query<{ n: string }>(
      'SELECT count(*) AS n FROM auth_users WHERE id = $1',
      [id],
    );
    expect(seenByAuth.rows[0]?.n).toBe('1');
    // The app role may read id (column grant); with no app.org_id there is no co-member, so no row.
    const seenByApp = await appPool.query<{ n: string }>('SELECT count(id) AS n FROM auth_users');
    expect(seenByApp.rows[0]?.n).toBe('0');
    const byId = await appPool.query('SELECT id FROM auth_users WHERE id = $1', [id]);
    expect(byId.rows).toEqual([]);
  });
});
