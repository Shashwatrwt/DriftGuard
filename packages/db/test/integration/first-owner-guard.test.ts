import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ConflictError } from '../../src/errors.js';
import { MIGRATIONS_FOLDER } from '../../src/migrate/migrate.js';
import { createOrgWithOwner } from '../../src/org/create-org-with-owner.js';
import {
  ALL_TABLES,
  createTestDatabase,
  newId,
  rawAppTx,
  seedMember,
  seedOrg,
  seedUser,
  snapshotAll,
} from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * N09 (M2 spec §8) and the T5 threat (§2, §3.4). REQUIREMENTS, not derived from the migration:
 *   as driftguard_app with app.org_id = an existing, populated org E, no path adds a membership to E;
 *   the only membership insert the app role can perform is the first owner of an org created in THIS transaction.
 * After every attempt the owner-role snapshot (row count + md5 of every row of every table) must be unchanged.
 * Rejections must be policy violations (42501), never an infinite-recursion error (42P17).
 */
let db: TestDb;
let app: pg.Pool;
let owner: pg.Pool;
let auth: pg.Pool;

let u1: string; // owner of E
let u2: string; // admin of E (seeded through the owner role)
let u3: string; // stranger
let orgE: string; // existing, populated
let orgF: string; // existing, no memberships at all

beforeAll(async () => {
  db = await createTestDatabase();
  app = new pg.Pool({ connectionString: db.appUrl, max: 4 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  auth = new pg.Pool({ connectionString: db.authUrl, max: 2 });
  u1 = await seedUser(auth, 'u1');
  u2 = await seedUser(auth, 'u2');
  u3 = await seedUser(auth, 'u3');
  orgE = (await createOrgWithOwner(app, u1, { slug: 'org-e', name: 'Org E' })).orgId;
  await seedMember(owner, orgE, u2, 'admin');
  orgF = (await seedOrg(app, 'f')).orgId;
});
afterAll(async () => {
  await Promise.all([app.end(), owner.end(), auth.end()]);
  await db.drop();
});

const snapshot = () => snapshotAll(owner, ALL_TABLES);

const insertMembership = (client: pg.PoolClient, orgId: string, userId: string, role: string) =>
  client.query(
    `INSERT INTO memberships (org_id, id, user_id, role, created_by) VALUES ($1, $2, $3, $4, 'test')`,
    [orgId, newId(), userId, role],
  );
const insertOrg = (client: pg.PoolClient, id: string, slug = `slug-${id}`) =>
  client.query('INSERT INTO orgs (id, slug, name) VALUES ($1, $2, $3)', [id, slug, 'Org']);

/** Runs `attempt`, expects Postgres error `code`, and the owner snapshot to be exactly what it was before. */
async function expectRejectedAndUnchanged(
  label: string,
  code: string,
  attempt: () => Promise<{ code: string; message: string } | null>,
): Promise<void> {
  const before = await snapshot();
  const error = await attempt();
  expect(error, `${label}: must be rejected`).not.toBeNull();
  expect(error?.code, `${label}: ${error?.message ?? ''}`).toBe(code);
  expect(await snapshot(), `${label}: owner snapshot changed`).toEqual(before);
}

describe('N09: no membership can be added to an existing org', () => {
  it('the fixture is what the test says: E is populated, F exists with no memberships', async () => {
    const counts = await owner.query<{ org_id: string; n: string }>(
      'SELECT org_id, count(*) AS n FROM memberships GROUP BY org_id',
    );
    expect(counts.rows).toEqual([{ org_id: orgE, n: '2' }]);
    const f = await owner.query('SELECT 1 FROM orgs WHERE id = $1', [orgF]);
    expect(f.rowCount).toBe(1);
  });

  it('INSERT orgs with the id of an existing org: 23505 on the primary key', async () => {
    const before = await snapshot();
    const error = await rawAppTx(app, { orgId: orgE, userId: u3 }, async (c) => {
      await insertOrg(c, orgE, 'a-brand-new-slug');
    });
    expect(error).toMatchObject({ code: '23505', constraint: 'orgs_pkey' });
    expect(await snapshot()).toEqual(before);
  });

  it('INSERT membership as owner in a LATER transaction (stranger, org E): policy violation', async () => {
    await expectRejectedAndUnchanged('later transaction, owner, stranger', '42501', () =>
      rawAppTx(app, { orgId: orgE, userId: u3 }, (c) =>
        insertMembership(c, orgE, u3, 'owner').then(() => undefined),
      ),
    );
  });

  it('... even for a user who is already a member, and for the existing owner themself (later transaction)', async () => {
    await expectRejectedAndUnchanged('later transaction, owner, existing admin', '42501', () =>
      rawAppTx(app, { orgId: orgE, userId: u2 }, (c) =>
        insertMembership(c, orgE, u2, 'owner').then(() => undefined),
      ),
    );
    await expectRejectedAndUnchanged('later transaction, owner, existing owner', '42501', () =>
      rawAppTx(app, { orgId: orgE, userId: u1 }, (c) =>
        insertMembership(c, orgE, u1, 'owner').then(() => undefined),
      ),
    );
  });

  it.each(['admin', 'member', 'viewer'])(
    'INSERT membership as %s in a later transaction: policy violation',
    async (role) => {
      await expectRejectedAndUnchanged(`later transaction, ${role}`, '42501', () =>
        rawAppTx(app, { orgId: orgE, userId: u3 }, (c) =>
          insertMembership(c, orgE, u3, role).then(() => undefined),
        ),
      );
    },
  );

  it('the right user for an existing org with NO memberships: policy violation (created_at <> now())', async () => {
    await expectRejectedAndUnchanged('org F, right user, owner', '42501', () =>
      rawAppTx(app, { orgId: orgF, userId: u1 }, (c) =>
        insertMembership(c, orgF, u1, 'owner').then(() => undefined),
      ),
    );
  });

  it('app.user_id unset: policy violation (fail closed), also for org E', async () => {
    await expectRejectedAndUnchanged('org E, user unset', '42501', () =>
      rawAppTx(app, { orgId: orgE }, (c) =>
        insertMembership(c, orgE, u3, 'owner').then(() => undefined),
      ),
    );
    await expectRejectedAndUnchanged('org F, user unset', '42501', () =>
      rawAppTx(app, { orgId: orgF }, (c) =>
        insertMembership(c, orgF, u1, 'owner').then(() => undefined),
      ),
    );
  });

  it('a row for a different user than app.user_id: policy violation', async () => {
    await expectRejectedAndUnchanged('app.user_id = u2, row for u3', '42501', () =>
      rawAppTx(app, { orgId: orgE, userId: u2 }, (c) =>
        insertMembership(c, orgE, u3, 'owner').then(() => undefined),
      ),
    );
  });

  it('a membership row for ANOTHER org than app.org_id is rejected by tenant_isolation (42501), too', async () => {
    await expectRejectedAndUnchanged('org_id <> app.org_id', '42501', () =>
      rawAppTx(app, { orgId: orgF, userId: u3 }, (c) =>
        insertMembership(c, orgE, u3, 'owner').then(() => undefined),
      ),
    );
  });
});

describe('N09: the four conditions of the guard are each necessary (creating transaction)', () => {
  /** A creating transaction: new org N, then `insert`. Everything but the one thing under test is correct. */
  const creating = (
    ctx: { user?: string },
    insert: (c: pg.PoolClient, orgId: string) => Promise<unknown>,
  ) => {
    const orgId = newId();
    return rawAppTx(
      app,
      { orgId, ...(ctx.user === undefined ? {} : { userId: ctx.user }) },
      async (c) => {
        await insertOrg(c, orgId);
        await insert(c, orgId);
      },
    );
  };

  it('positive control: all four hold, so the first owner insert SUCCEEDS (and is not a 42P17 recursion error)', async () => {
    const error = await creating({ user: u3 }, (c, o) => insertMembership(c, o, u3, 'owner'));
    expect(error).toBeNull();
  });

  it('role <> owner alone is enough to reject (admin, member, viewer)', async () => {
    for (const role of ['admin', 'member', 'viewer']) {
      const error = await creating({ user: u3 }, (c, o) => insertMembership(c, o, u3, role));
      expect(error?.code, role).toBe('42501');
    }
  });

  it('user_id <> app_current_user() alone is enough to reject', async () => {
    const error = await creating({ user: u3 }, (c, o) => insertMembership(c, o, u2, 'owner'));
    expect(error?.code).toBe('42501');
  });

  it('app.user_id unset alone is enough to reject', async () => {
    const error = await creating({}, (c, o) => insertMembership(c, o, u3, 'owner'));
    expect(error?.code).toBe('42501');
  });

  it('"org created in this transaction" alone is enough to reject (covered above for org F, with every other condition true)', async () => {
    // org F has no memberships, the user is right, the role is owner: only created_at = now() is false.
    const error = await rawAppTx(app, { orgId: orgF, userId: u3 }, (c) =>
      insertMembership(c, orgF, u3, 'owner').then(() => undefined),
    );
    expect(error?.code).toBe('42501');
  });

  it('"no other membership" alone is enough to reject: a second owner row for the SAME user is a policy violation (42501), not the unique index (23505)', async () => {
    const error = await creating({ user: u3 }, async (c, o) => {
      await insertMembership(c, o, u3, 'owner');
      await insertMembership(c, o, u3, 'owner');
    });
    expect(error?.code).toBe('42501');
  });

  it('a second owner row for ANOTHER user in the same transaction is rejected too', async () => {
    const error = await creating({ user: u3 }, async (c, o) => {
      await insertMembership(c, o, u3, 'owner');
      await insertMembership(c, o, u2, 'owner');
    });
    expect(error?.code).toBe('42501');
  });

  it('a first owner for an org created in this transaction cannot be followed by a later-transaction insert', async () => {
    const orgId = newId();
    expect(
      await rawAppTx(app, { orgId, userId: u3 }, async (c) => {
        await insertOrg(c, orgId);
        await insertMembership(c, orgId, u3, 'owner');
      }),
    ).toBeNull();
    const error = await rawAppTx(app, { orgId, userId: u3 }, (c) =>
      insertMembership(c, orgId, u2, 'owner').then(() => undefined),
    );
    expect(error?.code).toBe('42501');
  });
});

describe('U7: now() equals orgs.created_at in the creating transaction and in no later one', () => {
  it('equal after later statements and a sleep; different in the next transaction', async () => {
    const orgId = newId();
    const equal = async (c: pg.PoolClient): Promise<boolean> =>
      (
        await c.query<{ eq: boolean }>('SELECT created_at = now() AS eq FROM orgs WHERE id = $1', [
          orgId,
        ])
      ).rows[0]?.eq === true;
    const inside: boolean[] = [];
    expect(
      await rawAppTx(app, { orgId, userId: u3 }, async (c) => {
        await insertOrg(c, orgId);
        inside.push(await equal(c));
        await c.query('SELECT pg_sleep(0.2)');
        inside.push(await equal(c));
      }),
    ).toBeNull();
    expect(inside).toEqual([true, true]);
    let later = true;
    await rawAppTx(app, { orgId }, async (c) => {
      later = await equal(c);
    });
    expect(later).toBe(false);
  });
});

describe('T5 through the real function (layers 1 and 2)', () => {
  it('a colliding org id (forced through the test seam) is 23505 on orgs_pkey: the whole transaction rolls back and org E gains nothing', async () => {
    const before = await snapshot();
    const error = await createOrgWithOwner(
      app,
      u3,
      { slug: 'collision', name: 'Collision' },
      { generateId: () => orgE },
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).constraint).toBe('orgs_pkey');
    expect(await snapshot()).toEqual(before);
  });

  it('a taken slug is a ConflictError and writes nothing (no org, membership or audit row)', async () => {
    const before = await snapshot();
    await expect(
      createOrgWithOwner(app, u3, { slug: 'org-e', name: 'Again' }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(await snapshot()).toEqual(before);
  });

  it('the input schema is strict: an id, orgId or ownerId in the input is rejected before any SQL runs (layer 1)', async () => {
    const before = await snapshot();
    for (const extra of [{ id: orgE }, { orgId: orgE }, { ownerId: u1 }]) {
      await expect(createOrgWithOwner(app, u3, { slug: 'x', name: 'X', ...extra })).rejects.toThrow(
        /invalid input/,
      );
    }
    expect(await snapshot()).toEqual(before);
  });
});

describe('SABOTAGE CONTROL: without the restrictive policy, the hole is real and N09 would fail', () => {
  it('drops first_owner_guard (owner role, throwaway database): the stranger-owner insert into E SUCCEEDS; after re-creating it, it fails again', async () => {
    const sab = await createTestDatabase();
    const sabApp = new pg.Pool({ connectionString: sab.appUrl, max: 2 });
    const sabOwner = new pg.Pool({ connectionString: sab.ownerUrl, max: 1 });
    const sabAuth = new pg.Pool({ connectionString: sab.authUrl, max: 1 });
    try {
      const owner1 = await seedUser(sabAuth, 'o1');
      const stranger = await seedUser(sabAuth, 's1');
      const { orgId } = await createOrgWithOwner(sabApp, owner1, { slug: 'sab', name: 'Sab' });

      const definition = async (): Promise<unknown> =>
        (
          await sabOwner.query(
            `SELECT polname, polcmd, polpermissive, polroles::regrole[]::text AS roles,
                    pg_get_expr(polwithcheck, polrelid) AS with_check
             FROM pg_policy WHERE polname = 'first_owner_guard'`,
          )
        ).rows;
      const original = await definition();
      expect(original).toHaveLength(1);

      const attack = () =>
        rawAppTx(sabApp, { orgId, userId: stranger }, (c) =>
          insertMembership(c, orgId, stranger, 'owner').then(() => undefined),
        );

      expect((await attack())?.code, 'with the guard in place').toBe('42501');

      await sabOwner.query('DROP POLICY first_owner_guard ON memberships');
      const hole = await attack();
      expect(
        hole,
        'without the guard the stranger becomes an owner of org E: the hole N09 closes',
      ).toBeNull();
      const members = await sabOwner.query(
        'SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2 AND role = $3',
        [orgId, stranger, 'owner'],
      );
      expect(members.rowCount).toBe(1);

      // Revert: undo the attack, then re-create the policy from the migration text itself.
      await sabOwner.query('DELETE FROM memberships WHERE org_id = $1 AND user_id = $2', [
        orgId,
        stranger,
      ]);
      const migration = readFileSync(
        join(MIGRATIONS_FOLDER, '0010_m2b1_rls_grants_first_owner_guard.sql'),
        'utf8',
      );
      const create = /CREATE POLICY "first_owner_guard"[\s\S]*?;\s*$/m.exec(migration)?.[0];
      if (create === undefined) throw new Error('policy statement not found in migration 0010');
      await sabOwner.query(create);
      expect(await definition(), 'the re-created policy equals the original').toEqual(original);
      expect((await attack())?.code, 'after the revert').toBe('42501');
    } finally {
      await Promise.all([sabApp.end(), sabOwner.end(), sabAuth.end()]);
      await sab.drop();
    }
  });
});
