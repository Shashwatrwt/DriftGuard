import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createOrgWithOwner } from '../../src/org/create-org-with-owner.js';
import {
  ALL_TABLES,
  createTestDatabase,
  newId,
  pgError,
  rawAppTx,
  seedMember,
  seedUser,
  snapshotAll,
} from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * N02 (M2b-1 part), M2 spec §8: as driftguard_app under org A, org B's memberships and audit_events are invisible and
 * unwritable. The app role's column privileges on memberships (UPDATE (role, removed_at, removed_by) only) are
 * enforced, not just listed. Second members are seeded through the owner role (named harness exception, §3.4).
 */
let db: TestDb;
let app: pg.Pool;
let owner: pg.Pool;
let auth: pg.Pool;
let ua: string;
let ub: string;
let uc: string;
let a: string;
let b: string;

beforeAll(async () => {
  db = await createTestDatabase();
  app = new pg.Pool({ connectionString: db.appUrl, max: 3 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
  [ua, ub, uc] = [
    await seedUser(auth, 'a'),
    await seedUser(auth, 'b'),
    await seedUser(auth, 'c'),
  ] as [string, string, string];
  a = (await createOrgWithOwner(app, ua, { slug: 'org-a', name: 'A' })).orgId;
  b = (await createOrgWithOwner(app, ub, { slug: 'org-b', name: 'B' })).orgId;
  await seedMember(owner, a, uc, 'viewer');
});
afterAll(async () => {
  await Promise.all([app.end(), owner.end(), auth.end()]);
  await db.drop();
});

const count = async (orgId: string | undefined, table: string): Promise<string[]> => {
  const out: string[] = [];
  const error = await rawAppTx(app, orgId === undefined ? {} : { orgId }, async (c) => {
    const { rows } = await c.query<{ org_id: string }>(`SELECT org_id FROM ${table}`);
    out.push(...rows.map((r) => r.org_id));
  });
  expect(error).toBeNull();
  return out;
};

describe.each(['memberships', 'audit_events'])('%s: tenant isolation', (table) => {
  it('no tenant set: 0 rows, no error', async () => {
    expect(await count(undefined, table)).toEqual([]);
  });

  it('org A sees only org A rows, org B only org B rows', async () => {
    const seenByA = await count(a, table);
    const seenByB = await count(b, table);
    expect(seenByA.length).toBeGreaterThan(0);
    expect(seenByB.length).toBeGreaterThan(0);
    expect(seenByA.every((o) => o === a)).toBe(true);
    expect(seenByB.every((o) => o === b)).toBe(true);
  });
});

describe('writes across tenants', () => {
  it("under org A, inserting a membership with org B's org_id is rejected (42501)", async () => {
    const error = await rawAppTx(app, { orgId: a, userId: uc }, (c) =>
      c
        .query(
          `INSERT INTO memberships (org_id, id, user_id, role, created_by) VALUES ($1, $2, $3, 'viewer', 't')`,
          [b, newId(), uc],
        )
        .then(() => undefined),
    );
    expect(error?.code).toBe('42501');
  });

  it("under org A, inserting an audit event with org B's org_id is rejected (42501)", async () => {
    const error = await rawAppTx(app, { orgId: a }, (c) =>
      c
        .query(
          `INSERT INTO audit_events (org_id, id, actor, action, target_type, details)
           VALUES ($1, $2, 't', 'org.created', 'org', '{}')`,
          [b, newId()],
        )
        .then(() => undefined),
    );
    expect(error?.code).toBe('42501');
  });

  it("under org A, an UPDATE of org B's membership matches 0 rows and B is unchanged", async () => {
    const before = await snapshotAll(owner, ALL_TABLES);
    let updated = -1;
    const error = await rawAppTx(app, { orgId: a }, async (c) => {
      updated =
        (await c.query(`UPDATE memberships SET role = 'viewer' WHERE org_id = $1`, [b])).rowCount ??
        -1;
    });
    expect(error).toBeNull();
    expect(updated).toBe(0);
    expect(await snapshotAll(owner, ALL_TABLES)).toEqual(before);
  });

  it('within org A the app role may change role and removal columns (soft removal), nothing else', async () => {
    let changed = -1;
    expect(
      await rawAppTx(app, { orgId: a }, async (c) => {
        changed =
          (
            await c.query(
              `UPDATE memberships SET role = 'member', removed_at = now(), removed_by = 'user:x'
               WHERE org_id = $1 AND user_id = $2`,
              [a, uc],
            )
          ).rowCount ?? -1;
      }),
    ).toBeNull();
    expect(changed).toBe(1);

    for (const set of [
      `user_id = '${ub}'`,
      `org_id = '${b}'`,
      "created_by = 'forged'",
      'created_at = now()',
      `id = '${newId()}'`,
    ]) {
      const error = await rawAppTx(app, { orgId: a }, (c) =>
        c.query(`UPDATE memberships SET ${set} WHERE false`).then(() => undefined),
      );
      expect(error?.code, set).toBe('42501');
    }
  });

  it('DELETE and TRUNCATE on memberships are refused (42501): removal is soft', async () => {
    for (const statement of ['DELETE FROM memberships', 'TRUNCATE memberships']) {
      const error = await rawAppTx(app, { orgId: a }, (c) =>
        c.query(statement).then(() => undefined),
      );
      expect(error?.code, statement).toBe('42501');
    }
  });

  it('a removed user can be re-added as a NEW row; two ACTIVE rows for one user in one org are refused (23505)', async () => {
    // Owner role (harness exception): the app role cannot insert a second member (first_owner_guard).
    await seedMember(owner, a, uc, 'member'); // uc was soft-removed above, so this is a new active row
    const dup = await pgError(() =>
      owner.query(
        `INSERT INTO memberships (org_id, id, user_id, role, created_by) VALUES ($1, $2, $3, 'admin', 'h')`,
        [a, newId(), uc],
      ),
    );
    expect(dup).toMatchObject({ code: '23505', constraint: 'memberships_org_user_active_unique' });
  });

  it('memberships.user_id must exist in auth_users (23503) and cannot be deleted from under a membership (RESTRICT)', async () => {
    const missing = await pgError(() =>
      owner.query(
        `INSERT INTO memberships (org_id, id, user_id, role, created_by) VALUES ($1, $2, $3, 'viewer', 'h')`,
        [a, newId(), newId()],
      ),
    );
    expect(missing).toMatchObject({
      code: '23503',
      constraint: 'memberships_user_id_auth_users_id_fk',
    });
    const restrict = await pgError(() => owner.query('DELETE FROM auth_users WHERE id = $1', [ua]));
    expect(restrict).toMatchObject({
      code: '23503',
      constraint: 'memberships_user_id_auth_users_id_fk',
    });
  });
});
