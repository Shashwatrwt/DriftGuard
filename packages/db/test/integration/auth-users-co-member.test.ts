import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createOrgWithOwner } from '../../src/org/create-org-with-owner.js';
import {
  createTestDatabase,
  pgError,
  rawAppTx,
  seedMember,
  seedUser,
  snapshotAll,
} from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * M2 spec §3.2 / §4.6 / N02 (M2c-2, migration 0013): the app role reads `auth_users (id, name, email)` for the ACTIVE
 * members of the CURRENT org only, and nothing else of that table. Expectations are written from the spec, not from the
 * policy text:
 *   org A = owner ua, viewer uc, ue (also in B), ud (soft-removed from A); org B = owner ub, ue; ux = in no org.
 * Every read below is the app role through `rawAppTx`, which sets `app.org_id` the way a (buggy) caller could.
 * It also holds the "Better Auth is unaffected" gate for 0013 (the auth role's policy and view are unchanged).
 */
let db: TestDb;
let app: pg.Pool;
let owner: pg.Pool;
let auth: pg.Pool;
const u = {} as Record<'a' | 'b' | 'c' | 'd' | 'e' | 'x', string>;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  db = await createTestDatabase();
  app = new pg.Pool({ connectionString: db.appUrl, max: 3 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  auth = new pg.Pool({ connectionString: db.authUrl, max: 2 });
  for (const k of ['a', 'b', 'c', 'd', 'e', 'x'] as const) u[k] = await seedUser(auth, k);
  orgA = (await createOrgWithOwner(app, u.a, { slug: 'co-a', name: 'A' })).orgId;
  orgB = (await createOrgWithOwner(app, u.b, { slug: 'co-b', name: 'B' })).orgId;
  await seedMember(owner, orgA, u.c, 'viewer');
  await seedMember(owner, orgA, u.e, 'member');
  await seedMember(owner, orgA, u.d, 'member', true); // removed
  await seedMember(owner, orgB, u.e, 'admin');
});
afterAll(async () => {
  await Promise.all([app.end(), owner.end(), auth.end()]);
  await db.drop();
});

const sorted = (ids: string[]): string[] => [...ids].sort();

async function readIds(ctx: { orgId?: string }, where = ''): Promise<string[]> {
  const out: string[] = [];
  const error = await rawAppTx(app, ctx, async (c) => {
    const { rows } = await c.query<{ id: string }>(`SELECT id FROM auth_users ${where}`);
    out.push(...rows.map((r) => r.id));
  });
  expect(error).toBeNull();
  return sorted(out);
}

describe('what the app role sees of auth_users', () => {
  it('under org A: exactly the active members of A (owner, viewer, and the user who is in both orgs)', async () => {
    expect(await readIds({ orgId: orgA })).toEqual(sorted([u.a, u.c, u.e]));
  });

  it('under org B: exactly the active members of B', async () => {
    expect(await readIds({ orgId: orgB })).toEqual(sorted([u.b, u.e]));
  });

  it('a user who shares no org with the current one is invisible even when selected by id', async () => {
    expect(await readIds({ orgId: orgA }, `WHERE id = '${u.b}'`)).toEqual([]);
    expect(await readIds({ orgId: orgA }, `WHERE id = '${u.x}'`)).toEqual([]);
  });

  it('a soft-removed member is invisible, also when selected by id', async () => {
    expect(await readIds({ orgId: orgA }, `WHERE id = '${u.d}'`)).toEqual([]);
  });

  it('with no tenant set, or a tenant that does not exist, nothing is visible (fails closed)', async () => {
    expect(await readIds({})).toEqual([]);
    expect(await readIds({ orgId: '00000000-0000-4000-8000-000000000000' })).toEqual([]);
  });

  it('removal takes effect on the very next read (owner-role removal of ue from A)', async () => {
    const before = await readIds({ orgId: orgA });
    expect(before).toContain(u.e);
    await owner.query(
      "UPDATE memberships SET removed_at = now(), removed_by = 'harness' WHERE org_id = $1 AND user_id = $2 AND removed_at IS NULL",
      [orgA, u.e],
    );
    expect(await readIds({ orgId: orgA })).toEqual(sorted([u.a, u.c]));
    // Still visible under B, where ue is active.
    expect(await readIds({ orgId: orgB })).toEqual(sorted([u.b, u.e]));
    await seedMember(owner, orgA, u.e, 'member'); // restore for later tests (a new row, as spec §3.3)
  });

  it('the member-list join (memberships to auth_users, active rows) returns the same people as the policy', async () => {
    const out: { user_id: string; name: string; email: string; role: string }[] = [];
    const error = await rawAppTx(app, { orgId: orgA }, async (c) => {
      const { rows } = await c.query<{
        user_id: string;
        name: string;
        email: string;
        role: string;
      }>(
        `SELECT m.user_id, u.name, u.email, m.role FROM memberships m
         JOIN auth_users u ON u.id = m.user_id WHERE m.removed_at IS NULL ORDER BY m.user_id`,
      );
      out.push(...rows);
    });
    expect(error).toBeNull();
    expect(out.map((r) => r.user_id)).toEqual(sorted([u.a, u.c, u.e]));
    expect(out.find((r) => r.user_id === u.a)).toMatchObject({ role: 'owner', name: 'Test a' });
  });
});

describe('what the app role cannot read or write on auth_users', () => {
  it('SELECT *, and every column other than id, name and email, is 42501 (also under a tenant)', async () => {
    for (const statement of [
      'SELECT * FROM auth_users',
      'SELECT email_verified FROM auth_users',
      'SELECT image FROM auth_users',
      'SELECT created_at FROM auth_users',
      'SELECT updated_at FROM auth_users',
      'SELECT id, email_verified FROM auth_users',
    ]) {
      const bare = await pgError(() => app.query(statement));
      expect(bare?.code, statement).toBe('42501');
      const error = await rawAppTx(app, { orgId: orgA }, async (c) => {
        await c.query(statement);
      });
      expect(error?.code, `${statement} (tenant set)`).toBe('42501');
    }
  });

  it('INSERT, UPDATE and DELETE are 42501, and no row changed', async () => {
    const before = await snapshotAll(owner, ['auth_users']);
    for (const statement of [
      "INSERT INTO auth_users (id, name, email) VALUES (gen_random_uuid(), 'x', 'x@example.test')",
      "UPDATE auth_users SET name = 'forged'",
      "UPDATE auth_users SET email = 'forged@example.test' WHERE false",
      'DELETE FROM auth_users',
    ]) {
      const error = await rawAppTx(app, { orgId: orgA }, async (c) => {
        await c.query(statement);
      });
      expect(error?.code, statement).toBe('42501');
    }
    expect(await snapshotAll(owner, ['auth_users'])).toEqual(before);
  });

  it('the credentials and sessions tables stay unreachable (the policy did not widen anything else)', async () => {
    for (const statement of [
      'SELECT token FROM auth_sessions',
      'SELECT password FROM auth_accounts',
      'SELECT value FROM auth_verifications',
    ]) {
      const error = await rawAppTx(app, { orgId: orgA }, async (c) => {
        await c.query(statement);
      });
      expect(error?.code, statement).toBe('42501');
    }
  });
});

describe('Better Auth is unaffected by migration 0013 (gate (b) of the plan)', () => {
  it('the auth role still sees every user, with no tenant set and with a tenant set', async () => {
    const all = await owner.query<{ n: string }>('SELECT count(*) AS n FROM auth_users');
    expect(Number(all.rows[0]?.n)).toBe(6);
    const plain = await auth.query<{ n: string }>('SELECT count(*) AS n FROM auth_users');
    expect(plain.rows[0]?.n).toBe(all.rows[0]?.n);
    const client = await auth.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.org_id', $1, true)", [orgA]);
      const withTenant = await client.query<{ n: string }>('SELECT count(*) AS n FROM auth_users');
      await client.query('ROLLBACK');
      expect(withTenant.rows[0]?.n).toBe(all.rows[0]?.n);
    } finally {
      client.release();
    }
  });

  it('the auth role can still read every column and its UPDATE grants are unchanged', async () => {
    const { rows } = await auth.query<Record<string, unknown>>('SELECT * FROM auth_users LIMIT 1');
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual([
      'created_at',
      'email',
      'email_verified',
      'id',
      'image',
      'name',
      'updated_at',
    ]);
    const forbidden = await pgError(() =>
      auth.query("UPDATE auth_users SET name = 'x' WHERE false"),
    );
    expect(forbidden?.code).toBe('42501');
    await auth.query(
      'UPDATE auth_users SET email_verified = email_verified, updated_at = now() WHERE false',
    );
  });
});
