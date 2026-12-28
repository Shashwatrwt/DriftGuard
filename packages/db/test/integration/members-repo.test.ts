import { AUDIT_DETAILS } from '@driftguard/core';
import type { AuditAction, OrgAction, OrgRole } from '@driftguard/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ConflictError,
  ForbiddenError,
  LastOwnerError,
  NotFoundError,
  OrgBusyError,
  FreshSessionRequiredError,
  ValidationError,
  createDatabase,
} from '../../src/index.js';
import type { Database, MemberContext, MemberRepos } from '../../src/index.js';
import { withMember } from '../../src/tenant/with-member.js';
import {
  createTestDatabase,
  newId,
  pgError,
  recordingPool,
  seedMember,
  seedUser,
  snapshotAll,
  waitForLockWaiters,
} from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * M2c-2: the `members` repository of the `withMember` door at DATABASE level (M2 spec §4.3-4.6, N04/N05/N24 part 2 at
 * this level; the HTTP versions are M2c-3). The expectation grids below are HAND-WRITTEN from the rule table (they never
 * call `checkRoleChange` or `can`) and are a second, independent copy of the grid in core's `member-rules.test.ts`.
 *
 * Seeding uses the OWNER role (named harness exception): the app role cannot insert a second member. Every row of the
 * grid gets its own org, so an allowed row cannot change the next row, and a BACKUP OWNER exists in every org so that the
 * last-owner rule never fires in a row that is about the target rules.
 *
 * The grid calls the repository through a door declared with `member:read` (every role holds it). A route declared with
 * a weaker action than the method needs must not make the repository act: the repository re-checks the method's own
 * action against the role it re-reads under the lock (F2 of the plan).
 */
const ROLES: readonly OrgRole[] = ['owner', 'admin', 'member', 'viewer'];

/**
 * Role change `actor/target->to`. 'any' = allowed with any session; 'fresh' = allowed with a fresh session, 403
 * `reauth_required` with a stale one. Every key not listed is FORBIDDEN (403 `forbidden`, whatever the session).
 */
const ROLE_CHANGE_ALLOWED = new Map<string, 'any' | 'fresh'>([
  // an owner acts on a non-owner: anything except granting owner needs no fresh session
  ['owner/admin->admin', 'any'],
  ['owner/admin->member', 'any'],
  ['owner/admin->viewer', 'any'],
  ['owner/admin->owner', 'fresh'],
  ['owner/member->admin', 'any'],
  ['owner/member->member', 'any'],
  ['owner/member->viewer', 'any'],
  ['owner/member->owner', 'fresh'],
  ['owner/viewer->admin', 'any'],
  ['owner/viewer->member', 'any'],
  ['owner/viewer->viewer', 'any'],
  ['owner/viewer->owner', 'fresh'],
  // an owner acts on another owner: every outcome needs a fresh session (revoking owner is gated, owner decision)
  ['owner/owner->owner', 'fresh'],
  ['owner/owner->admin', 'fresh'],
  ['owner/owner->member', 'fresh'],
  ['owner/owner->viewer', 'fresh'],
  // an admin acts only between member and viewer
  ['admin/member->member', 'any'],
  ['admin/member->viewer', 'any'],
  ['admin/viewer->member', 'any'],
  ['admin/viewer->viewer', 'any'],
]);

/** Removal `actor/target`. Same encoding; absent = forbidden. */
const REMOVAL_ALLOWED = new Map<string, 'any' | 'fresh'>([
  ['owner/owner', 'fresh'],
  ['owner/admin', 'any'],
  ['owner/member', 'any'],
  ['owner/viewer', 'any'],
  ['admin/member', 'any'],
  ['admin/viewer', 'any'],
]);

let db: TestDb;
let database: Database;
let owner: pg.Pool;
let appPoll: pg.Pool;
let actorUser: string;
let targetUser: string;
let backupUser: string;
let counter = 0;

beforeAll(async () => {
  db = await createTestDatabase();
  database = createDatabase(db.appUrl, { maxConnections: 6, memberLockTimeoutMs: 15_000 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 4 });
  appPoll = new pg.Pool({ connectionString: db.appUrl, max: 1 });
  const auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
  actorUser = await seedUser(auth, 'actor');
  targetUser = await seedUser(auth, 'target');
  backupUser = await seedUser(auth, 'backup');
  await auth.end();
});
afterAll(async () => {
  await database.close();
  await owner.end();
  await appPoll.end();
  await db.drop();
});

interface World {
  orgId: string;
  actorRow: string;
  targetRow: string;
  backupRow: string;
}

/** A fresh org: a backup owner, an actor with `actorRole`, a target with `targetRole`. Owner-role seeding. */
async function world(actorRole: OrgRole, targetRole: OrgRole): Promise<World> {
  const orgId = newId();
  counter += 1;
  await owner.query('INSERT INTO orgs (id, slug, name) VALUES ($1, $2, $3)', [
    orgId,
    `w${String(counter)}`,
    `World ${String(counter)}`,
  ]);
  const backupRow = await seedMember(owner, orgId, backupUser, 'owner');
  const actorRow = await seedMember(owner, orgId, actorUser, actorRole);
  const targetRow = await seedMember(owner, orgId, targetUser, targetRole);
  return { orgId, actorRow, targetRow, backupRow };
}

interface OrgState {
  memberships: string;
  audits: number;
}
const stateOf = async (orgId: string): Promise<OrgState> => {
  const m = await owner.query<{ h: string }>(
    "SELECT md5(coalesce(string_agg(m::text, '|' ORDER BY m::text), '')) AS h FROM memberships m WHERE org_id = $1",
    [orgId],
  );
  const a = await owner.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM audit_events WHERE org_id = $1',
    [orgId],
  );
  return { memberships: m.rows[0]?.h ?? '', audits: a.rows[0]?.n ?? -1 };
};
const roleOf = async (orgId: string, userId: string): Promise<string | null> =>
  (
    await owner.query<{ role: string }>(
      'SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2 AND removed_at IS NULL',
      [orgId, userId],
    )
  ).rows[0]?.role ?? null;
const activeOwners = async (orgId: string): Promise<number> =>
  (
    await owner.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM memberships WHERE org_id = $1 AND role = 'owner' AND removed_at IS NULL",
      [orgId],
    )
  ).rows[0]?.n ?? -1;

interface AuditRow {
  actor: string;
  action: string;
  target_type: string;
  target_id: string;
  request_id: string | null;
  details: unknown;
}
const auditRows = async (orgId: string, action?: string): Promise<AuditRow[]> =>
  (
    await owner.query<AuditRow>(
      `SELECT actor, action, target_type, target_id, request_id, details FROM audit_events
       WHERE org_id = $1 ${action === undefined ? '' : 'AND action = $2'} ORDER BY id`,
      action === undefined ? [orgId] : [orgId, action],
    )
  ).rows;

const FRESH = (): Date => new Date();
const STALE = (): Date => new Date(Date.now() - 60 * 60 * 1000);

const door = <T>(
  orgId: string,
  userId: string,
  fn: (repos: MemberRepos, member: MemberContext) => Promise<T>,
  action: OrgAction = 'member:read',
): Promise<T> => database.withMember({ userId, orgId, action }, fn);

const outcome = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return 'ok';
  } catch (e) {
    if (e instanceof ForbiddenError) return 'forbidden';
    if (e instanceof FreshSessionRequiredError) return 'reauth_required';
    if (e instanceof LastOwnerError) return 'last_owner';
    if (e instanceof NotFoundError) return 'not_found';
    if (e instanceof OrgBusyError) return 'org_busy';
    if (e instanceof ConflictError) return 'conflict';
    if (e instanceof ValidationError) return 'validation';
    throw e;
  }
};

const expectedFor = (rule: 'any' | 'fresh' | undefined, fresh: boolean): string => {
  if (rule === undefined) return 'forbidden';
  if (rule === 'any') return 'ok';
  return fresh ? 'ok' : 'reauth_required';
};

describe('changeRole: every (actor, target, new role, session) row against the hand-written grid, with real rows', () => {
  const seen = new Set<string>();
  for (const actor of ROLES) {
    for (const target of ROLES) {
      for (const to of ROLES) {
        for (const fresh of [true, false]) {
          it(`${actor} changes ${target} -> ${to}, ${fresh ? 'fresh' : 'stale'} session`, async () => {
            const w = await world(actor, target);
            const want = expectedFor(ROLE_CHANGE_ALLOWED.get(`${actor}/${target}->${to}`), fresh);
            seen.add(want);
            const before = await stateOf(w.orgId);
            let result: { member: { userId: string; role: string }; changed: boolean } | undefined;
            const got = await outcome(async () => {
              result = await door(w.orgId, actorUser, (r) =>
                r.members.changeRole({
                  userId: targetUser,
                  role: to,
                  sessionCreatedAt: fresh ? FRESH() : STALE(),
                }),
              );
            });
            expect(got).toBe(want);
            const after = await stateOf(w.orgId);
            if (want === 'ok' && target !== to) {
              expect(result).toEqual({ member: { userId: targetUser, role: to }, changed: true });
              expect(await roleOf(w.orgId, targetUser)).toBe(to);
              expect(after.audits).toBe(1);
              const rows = await auditRows(w.orgId);
              expect(rows).toHaveLength(1);
              expect(rows[0]).toMatchObject({
                actor: `user:${actorUser}`,
                action: 'member.role_changed',
                target_type: 'member',
                target_id: w.targetRow,
                request_id: null,
              });
              expect(AUDIT_DETAILS['member.role_changed'].parse(rows[0]?.details)).toEqual({
                userId: targetUser,
                from: target,
                to,
              });
            } else {
              // denied rows and the no-op: nothing written, nothing audited
              expect(after).toEqual(before);
              expect(await roleOf(w.orgId, targetUser)).toBe(target);
              if (want === 'ok') {
                expect(result).toEqual({
                  member: { userId: targetUser, role: target },
                  changed: false,
                });
              }
            }
          });
        }
      }
    }
  }

  it('the grid is not vacuous: allowed, forbidden and reauth_required all occur; the table lists 20 allowed keys', () => {
    expect(seen).toEqual(new Set(['ok', 'forbidden', 'reauth_required']));
    expect(ROLE_CHANGE_ALLOWED.size).toBe(20);
  });
});

describe('remove: every (actor, target, session) row against the hand-written grid, with real rows', () => {
  for (const actor of ROLES) {
    for (const target of ROLES) {
      for (const fresh of [true, false]) {
        it(`${actor} removes ${target}, ${fresh ? 'fresh' : 'stale'} session`, async () => {
          const w = await world(actor, target);
          const want = expectedFor(REMOVAL_ALLOWED.get(`${actor}/${target}`), fresh);
          const before = await stateOf(w.orgId);
          const got = await outcome(() =>
            door(w.orgId, actorUser, (r) =>
              r.members.remove({ userId: targetUser, sessionCreatedAt: fresh ? FRESH() : STALE() }),
            ),
          );
          expect(got).toBe(want);
          if (want === 'ok') {
            expect(await roleOf(w.orgId, targetUser)).toBeNull();
            const removed = await owner.query<{ removed_by: string; role: string }>(
              'SELECT removed_by, role FROM memberships WHERE org_id = $1 AND id = $2 AND removed_at IS NOT NULL',
              [w.orgId, w.targetRow],
            );
            expect(removed.rows).toEqual([{ removed_by: `user:${actorUser}`, role: target }]);
            const rows = await auditRows(w.orgId);
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({
              actor: `user:${actorUser}`,
              action: 'member.removed',
              target_type: 'member',
              target_id: w.targetRow,
            });
            expect(AUDIT_DETAILS['member.removed'].parse(rows[0]?.details)).toEqual({
              userId: targetUser,
              role: target,
            });
          } else {
            expect(await stateOf(w.orgId)).toEqual(before);
          }
        });
      }
    }
  }
});

describe('R0: nobody targets themselves with changeRole or remove (use leave)', () => {
  for (const role of ROLES) {
    it(`${role}: changeRole on self (to every role) and remove on self are forbidden, nothing changes`, async () => {
      const w = await world(role, 'viewer');
      const before = await stateOf(w.orgId);
      for (const to of ROLES) {
        for (const session of [FRESH(), STALE()]) {
          expect(
            await outcome(() =>
              door(w.orgId, actorUser, (r) =>
                r.members.changeRole({ userId: actorUser, role: to, sessionCreatedAt: session }),
              ),
            ),
          ).toBe('forbidden');
        }
      }
      expect(
        await outcome(() =>
          door(w.orgId, actorUser, (r) =>
            r.members.remove({ userId: actorUser, sessionCreatedAt: FRESH() }),
          ),
        ),
      ).toBe('forbidden');
      expect(await stateOf(w.orgId)).toEqual(before);
    });
  }
});

describe('the target must be an active member of THIS org (the same NotFoundError for every other case)', () => {
  it('unknown user, removed member, member of another org only, and a malformed id are all NotFound; nothing is written', async () => {
    const w = await world('owner', 'viewer');
    const otherOrg = await world('owner', 'admin'); // targetUser is a member of otherOrg, not of w after removal
    await owner.query(
      "UPDATE memberships SET removed_at = now(), removed_by = 'harness' WHERE org_id = $1 AND user_id = $2",
      [w.orgId, targetUser],
    );
    const before = await stateOf(w.orgId);
    const beforeOther = await stateOf(otherOrg.orgId);
    for (const userId of [newId(), targetUser, 'not-a-uuid', '', "x'; drop table memberships;--"]) {
      expect(
        await outcome(() =>
          door(w.orgId, actorUser, (r) =>
            r.members.changeRole({ userId, role: 'member', sessionCreatedAt: FRESH() }),
          ),
        ),
        `changeRole ${userId}`,
      ).toBe('not_found');
      expect(
        await outcome(() =>
          door(w.orgId, actorUser, (r) => r.members.remove({ userId, sessionCreatedAt: FRESH() })),
        ),
        `remove ${userId}`,
      ).toBe('not_found');
    }
    expect(await stateOf(w.orgId)).toEqual(before);
    expect(await stateOf(otherOrg.orgId)).toEqual(beforeOther);
  });

  it('a user removed and added again has a new row: the active row is the target, the old row is never touched', async () => {
    const w = await world('owner', 'member');
    await door(w.orgId, actorUser, (r) =>
      r.members.remove({ userId: targetUser, sessionCreatedAt: FRESH() }),
    );
    const secondRow = await seedMember(owner, w.orgId, targetUser, 'member');
    await door(w.orgId, actorUser, (r) =>
      r.members.changeRole({ userId: targetUser, role: 'viewer', sessionCreatedAt: FRESH() }),
    );
    const rows = await owner.query<{ id: string; role: string; removed: boolean }>(
      'SELECT id, role, removed_at IS NOT NULL AS removed FROM memberships WHERE org_id = $1 AND user_id = $2 ORDER BY removed DESC',
      [w.orgId, targetUser],
    );
    expect(rows.rows).toEqual([
      { id: w.targetRow, role: 'member', removed: true },
      { id: secondRow, role: 'viewer', removed: false },
    ]);
    const audits = await auditRows(w.orgId, 'member.role_changed');
    expect(audits.map((a) => a.target_id)).toEqual([secondRow]);
  });
});

describe('changeRole to the current role is a no-op: 200 changed:false, no UPDATE, no audit event', () => {
  it('writes nothing, also after the rules ran (a denied no-op stays denied)', async () => {
    const w = await world('owner', 'admin');
    const before = await stateOf(w.orgId);
    const result = await door(w.orgId, actorUser, (r) =>
      r.members.changeRole({ userId: targetUser, role: 'admin', sessionCreatedAt: FRESH() }),
    );
    expect(result).toEqual({ member: { userId: targetUser, role: 'admin' }, changed: false });
    expect(await stateOf(w.orgId)).toEqual(before);

    const w2 = await world('admin', 'admin');
    expect(
      await outcome(() =>
        door(w2.orgId, actorUser, (r) =>
          r.members.changeRole({ userId: targetUser, role: 'admin', sessionCreatedAt: FRESH() }),
        ),
      ),
    ).toBe('forbidden');
  });

  it('the no-op issues no UPDATE statement and no audit insert (statement recorder)', async () => {
    const w = await world('owner', 'member');
    const rec = recordingPool(db.appUrl);
    try {
      await withMember(
        rec.pool,
        { userId: actorUser, orgId: w.orgId, action: 'member:role_change' },
        (r) =>
          r.members.changeRole({ userId: targetUser, role: 'member', sessionCreatedAt: FRESH() }),
        { lockTimeoutMs: 15_000 },
      );
      expect(rec.statements.filter((s) => s.startsWith('update "memberships"'))).toEqual([]);
      expect(rec.statements.filter((s) => s.includes('insert into "audit_events"'))).toEqual([]);
    } finally {
      await rec.pool.end();
    }
  });
});

describe('leave: every role may leave (member:leave), only the last-owner rule applies', () => {
  for (const role of ROLES) {
    it(`${role} leaves: soft-removed, removed_by is the actor, one member.left event`, async () => {
      const w = await world(role, 'viewer');
      const result = await door(w.orgId, actorUser, (r) => r.members.leave(), 'member:leave');
      expect(result).toEqual({ member: { userId: actorUser, role } });
      expect(await roleOf(w.orgId, actorUser)).toBeNull();
      const row = await owner.query<{ removed_by: string }>(
        'SELECT removed_by FROM memberships WHERE org_id = $1 AND id = $2 AND removed_at IS NOT NULL',
        [w.orgId, w.actorRow],
      );
      expect(row.rows).toEqual([{ removed_by: `user:${actorUser}` }]);
      const rows = await auditRows(w.orgId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actor: `user:${actorUser}`,
        action: 'member.left',
        target_type: 'member',
        target_id: w.actorRow,
      });
      expect(AUDIT_DETAILS['member.left'].parse(rows[0]?.details)).toEqual({
        userId: actorUser,
        role,
      });
      // N07 at database level: the next call by the same user is NotFound (no membership), not Forbidden
      await expect(door(w.orgId, actorUser, (r) => r.members.list())).rejects.toBeInstanceOf(
        NotFoundError,
      );
    });
  }

  it('leaving a second time is NotFound (the membership is gone), and writes nothing', async () => {
    const w = await world('member', 'viewer');
    await door(w.orgId, actorUser, (r) => r.members.leave(), 'member:leave');
    const before = await stateOf(w.orgId);
    expect(
      await outcome(() => door(w.orgId, actorUser, (r) => r.members.leave(), 'member:leave')),
    ).toBe('not_found');
    expect(await stateOf(w.orgId)).toEqual(before);
  });
});

describe('N05: the last active owner can neither leave nor be removed, and a refusal writes nothing', () => {
  it('a sole owner leaving is last_owner (409), although an admin exists; the whole transaction rolled back', async () => {
    const orgId = newId();
    await owner.query('INSERT INTO orgs (id, slug, name) VALUES ($1, $2, $3)', [
      orgId,
      `sole-${orgId.slice(-8)}`,
      'Sole',
    ]);
    await seedMember(owner, orgId, actorUser, 'owner');
    await seedMember(owner, orgId, targetUser, 'admin');
    const before = await stateOf(orgId);
    expect(
      await outcome(() => door(orgId, actorUser, (r) => r.members.leave(), 'member:leave')),
    ).toBe('last_owner');
    expect(await stateOf(orgId)).toEqual(before);
    expect(await activeOwners(orgId)).toBe(1);
    // the same owner cannot demote or remove themselves either (R0), and the admin cannot remove the owner (R2/R3)
    expect(
      await outcome(() =>
        door(orgId, actorUser, (r) =>
          r.members.changeRole({ userId: actorUser, role: 'admin', sessionCreatedAt: FRESH() }),
        ),
      ),
    ).toBe('forbidden');
    expect(
      await outcome(() =>
        door(orgId, targetUser, (r) =>
          r.members.remove({ userId: actorUser, sessionCreatedAt: FRESH() }),
        ),
      ),
    ).toBe('forbidden');
    expect(await stateOf(orgId)).toEqual(before);
  });

  it('with a second owner: the first may leave, the second may not; a soft-removed owner does not count', async () => {
    const orgId = newId();
    await owner.query('INSERT INTO orgs (id, slug, name) VALUES ($1, $2, $3)', [
      orgId,
      `two-${orgId.slice(-8)}`,
      'Two',
    ]);
    await seedMember(owner, orgId, actorUser, 'owner');
    await seedMember(owner, orgId, targetUser, 'owner');
    await seedMember(owner, orgId, backupUser, 'owner', true); // removed: must not be counted
    expect(await activeOwners(orgId)).toBe(2);
    await door(orgId, actorUser, (r) => r.members.leave(), 'member:leave');
    expect(await activeOwners(orgId)).toBe(1);
    const before = await stateOf(orgId);
    expect(
      await outcome(() => door(orgId, targetUser, (r) => r.members.leave(), 'member:leave')),
    ).toBe('last_owner');
    expect(await stateOf(orgId)).toEqual(before);
  });

  it('owner demotes the other owner (fresh): the demoted one is an admin and can no longer touch the owner; the owner is then the last', async () => {
    const w = await world('owner', 'owner');
    await owner.query(
      "UPDATE memberships SET removed_at = now(), removed_by = 'harness' WHERE id = $1",
      [w.backupRow],
    );
    await door(w.orgId, actorUser, (r) =>
      r.members.changeRole({ userId: targetUser, role: 'admin', sessionCreatedAt: FRESH() }),
    );
    expect(await activeOwners(w.orgId)).toBe(1);
    expect(
      await outcome(() =>
        door(w.orgId, targetUser, (r) =>
          r.members.remove({ userId: actorUser, sessionCreatedAt: FRESH() }),
        ),
      ),
    ).toBe('forbidden');
    expect(
      await outcome(() => door(w.orgId, actorUser, (r) => r.members.leave(), 'member:leave')),
    ).toBe('last_owner');
    expect(await activeOwners(w.orgId)).toBe(1);
  });
});

describe('F2: the repository re-reads the actor and the target UNDER the lock (deterministic, no concurrency)', () => {
  it('an actor demoted after the door verified them is refused by the method (the door said admin, the table says viewer)', async () => {
    const w = await world('admin', 'member');
    const before = await stateOf(w.orgId);
    const got = await outcome(() =>
      door(w.orgId, actorUser, async (r, member) => {
        expect(member.role).toBe('admin'); // what the door verified
        await owner.query(
          "UPDATE memberships SET role = 'viewer' WHERE org_id = $1 AND user_id = $2 AND removed_at IS NULL",
          [w.orgId, actorUser],
        );
        await r.members.remove({ userId: targetUser, sessionCreatedAt: FRESH() });
      }),
    );
    expect(got).toBe('forbidden');
    expect(await roleOf(w.orgId, targetUser)).toBe('member');
    expect((await auditRows(w.orgId)).length).toBe(0);
    expect((await stateOf(w.orgId)).audits).toBe(before.audits);
  });

  it('an actor removed after the door verified them is NotFound, the target is untouched', async () => {
    const w = await world('admin', 'member');
    const got = await outcome(() =>
      door(w.orgId, actorUser, async (r) => {
        await owner.query(
          "UPDATE memberships SET removed_at = now(), removed_by = 'harness' WHERE id = $1",
          [w.actorRow],
        );
        await r.members.changeRole({
          userId: targetUser,
          role: 'viewer',
          sessionCreatedAt: FRESH(),
        });
      }),
    );
    expect(got).toBe('not_found');
    expect(await roleOf(w.orgId, targetUser)).toBe('member');
  });

  it('a target promoted to admin after the caller looked is judged on the CURRENT role (R2), not a stale one', async () => {
    const w = await world('admin', 'member');
    const got = await outcome(() =>
      door(w.orgId, actorUser, async (r) => {
        await owner.query("UPDATE memberships SET role = 'admin' WHERE id = $1", [w.targetRow]);
        await r.members.remove({ userId: targetUser, sessionCreatedAt: FRESH() });
      }),
    );
    expect(got).toBe('forbidden');
    expect(await roleOf(w.orgId, targetUser)).toBe('admin');
  });
});

describe('statement order of a member mutation (the lock comes first, the re-reads follow it)', () => {
  const idx = (statements: readonly string[], re: RegExp, from = 0): number =>
    statements.findIndex((s, i) => i >= from && re.test(s));

  async function trace(
    run: (pool: pg.Pool, w: World) => Promise<unknown>,
    actorRole: OrgRole,
    targetRole: OrgRole,
  ): Promise<string[]> {
    const w = await world(actorRole, targetRole);
    const rec = recordingPool(db.appUrl);
    try {
      await run(rec.pool, w);
      return rec.statements;
    } finally {
      await rec.pool.end();
    }
  }

  const checks: {
    name: string;
    actor: OrgRole;
    target: OrgRole;
    selectsAfterLock: number;
    run: (pool: pg.Pool, w: World) => Promise<unknown>;
  }[] = [
    {
      name: 'changeRole',
      actor: 'owner',
      target: 'member',
      selectsAfterLock: 2,
      run: (pool, w) =>
        withMember(
          pool,
          { userId: actorUser, orgId: w.orgId, action: 'member:role_change' },
          (r) =>
            r.members.changeRole({ userId: targetUser, role: 'viewer', sessionCreatedAt: FRESH() }),
          { lockTimeoutMs: 15_000 },
        ),
    },
    {
      name: 'remove',
      actor: 'owner',
      target: 'member',
      selectsAfterLock: 2,
      run: (pool, w) =>
        withMember(
          pool,
          { userId: actorUser, orgId: w.orgId, action: 'member:remove' },
          (r) => r.members.remove({ userId: targetUser, sessionCreatedAt: FRESH() }),
          { lockTimeoutMs: 15_000 },
        ),
    },
    {
      name: 'leave',
      actor: 'member',
      target: 'viewer',
      selectsAfterLock: 1,
      run: (pool, w) =>
        withMember(
          pool,
          { userId: actorUser, orgId: w.orgId, action: 'member:leave' },
          (r) => r.members.leave(),
          { lockTimeoutMs: 15_000 },
        ),
    },
  ];

  it.each(checks)(
    '$name: set lock_timeout, lock the org row, read the DB clock, re-read, write, recount, audit',
    async ({ actor, target, selectsAfterLock, run }) => {
      const s = await trace(run, actor, target);
      const text = s.join('\n');
      const lock = idx(s, /\bfor no key update\b/);
      expect(lock, text).toBeGreaterThan(0);
      expect(s[lock]).toMatch(/from "orgs"/);
      expect(s[lock - 1], text).toMatch(/set_config\('lock_timeout'/);
      // the door's own membership read precedes the lock; everything that decides or writes follows it
      const doorRead = idx(s, /from "memberships"/);
      expect(doorRead).toBeGreaterThan(-1);
      expect(doorRead).toBeLessThan(lock);
      const clock = idx(s, /clock_timestamp\(\)/, lock);
      expect(clock, text).toBeGreaterThan(lock);
      const update = idx(s, /^update "memberships"/);
      expect(update, text).toBeGreaterThan(clock);
      const reads = s.filter((x, i) => i > lock && i < update && x.includes('from "memberships"'));
      expect(reads.length, text).toBe(selectsAfterLock);
      const recount = idx(s, /count\(/, update);
      expect(recount, text).toBeGreaterThan(update);
      const audit = idx(s, /insert into "audit_events"/);
      expect(audit, text).toBeGreaterThan(recount);
      // exactly one lock, one update, one audit insert
      expect(s.filter((x) => /\bfor no key update\b/.test(x))).toHaveLength(1);
      expect(s.filter((x) => x.startsWith('update "memberships"'))).toHaveLength(1);
      expect(s.filter((x) => x.includes('insert into "audit_events"'))).toHaveLength(1);
    },
  );

  it('the update is a compare-and-set: it filters on the role that was read (a stale target matches 0 rows)', async () => {
    const s = await trace(checks[0]?.run ?? (() => Promise.resolve()), 'owner', 'member');
    const update = s.find((x) => x.startsWith('update "memberships"')) ?? '';
    expect(update).toMatch(/"removed_at" is null/);
    expect(update).toMatch(/"role" = \$\d+/);
    expect(update.match(/"role" = \$\d+/g)?.length).toBe(2); // SET role = $1 ... WHERE ... role = $n
  });

  it('input validation and the permission re-check come before any lock is taken', async () => {
    const w = await world('viewer', 'member');
    const rec = recordingPool(db.appUrl);
    try {
      const bad = async (input: unknown): Promise<string> =>
        outcome(() =>
          withMember(
            rec.pool,
            { userId: actorUser, orgId: w.orgId, action: 'member:read' },
            (r) =>
              r.members.changeRole(input as Parameters<MemberRepos['members']['changeRole']>[0]),
            { lockTimeoutMs: 15_000 },
          ),
        );
      expect(await bad({ userId: targetUser, role: 'god', sessionCreatedAt: FRESH() })).toBe(
        'validation',
      );
      expect(await bad({ userId: targetUser, role: 'member', sessionCreatedAt: 'yesterday' })).toBe(
        'validation',
      );
      expect(
        await bad({ userId: targetUser, role: 'member', sessionCreatedAt: new Date('nope') }),
      ).toBe('validation');
      expect(
        await bad({
          userId: targetUser,
          role: 'member',
          sessionCreatedAt: FRESH(),
          orgId: newId(),
        }),
      ).toBe('validation');
      expect(rec.statements.filter((x) => /\bfor no key update\b/.test(x))).toEqual([]);
      expect(rec.statements.filter((x) => x.startsWith('update "memberships"'))).toEqual([]);
    } finally {
      await rec.pool.end();
    }
  });
});

describe('members.list: who is listed, and who sees an email', () => {
  let orgId: string;
  const label = ['lo', 'la', 'lm', 'lv', 'lr', 'lx'] as const;
  const ids = {} as Record<(typeof label)[number], string>;
  let orgB: string;

  beforeAll(async () => {
    const auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
    for (const l of label) ids[l] = await seedUser(auth, l);
    await auth.end();
    orgId = newId();
    orgB = newId();
    for (const [id, slug] of [
      [orgId, 'list-a'],
      [orgB, 'list-b'],
    ] as const) {
      await owner.query('INSERT INTO orgs (id, slug, name) VALUES ($1, $2, $3)', [id, slug, slug]);
    }
    await seedMember(owner, orgId, ids.lo, 'owner');
    await seedMember(owner, orgId, ids.la, 'admin');
    await seedMember(owner, orgId, ids.lm, 'member');
    await seedMember(owner, orgId, ids.lv, 'viewer');
    await seedMember(owner, orgId, ids.lr, 'member', true); // removed
    await seedMember(owner, orgB, ids.lx, 'owner'); // another org only
  });

  const visible: Record<string, boolean> = { lo: true, la: true, lm: false, lv: false };

  it.each(['lo', 'la', 'lm', 'lv'] as const)(
    'as %s: the 4 active members, oldest first; email only for owner and admin',
    async (who) => {
      const list = await door(orgId, ids[who], (r) => r.members.list());
      expect(list.map((m) => m.userId)).toEqual([ids.lo, ids.la, ids.lm, ids.lv]);
      expect(list.map((m) => m.role)).toEqual(['owner', 'admin', 'member', 'viewer']);
      expect(list.map((m) => m.name)).toEqual(['Test lo', 'Test la', 'Test lm', 'Test lv']);
      for (const m of list) {
        if (visible[who])
          expect(m.email).toBe(`${m.name.replace('Test ', '')}-${m.userId}@example.test`);
        else expect(m.email).toBeNull();
        expect(m.joinedAt).toBeInstanceOf(Date);
        expect(Object.keys(m).sort()).toEqual(['email', 'joinedAt', 'name', 'role', 'userId']);
      }
      expect(list.map((m) => m.userId)).not.toContain(ids.lr);
      expect(list.map((m) => m.userId)).not.toContain(ids.lx);
    },
  );

  it('a member or viewer never selects the email column at all (statement recorder); owner and admin do', async () => {
    for (const [who, expectEmail] of [
      ['lo', true],
      ['la', true],
      ['lm', false],
      ['lv', false],
    ] as const) {
      const rec = recordingPool(db.appUrl);
      try {
        await withMember(
          rec.pool,
          { userId: ids[who], orgId, action: 'member:read' },
          (r) => r.members.list(),
          { lockTimeoutMs: 15_000 },
        );
        const emailStatements = rec.statements.filter((s) => /\bemail\b/.test(s));
        expect(emailStatements.length, `${who}: ${rec.statements.join(' | ')}`).toBe(
          expectEmail ? 1 : 0,
        );
        // never the whole row, whatever the role
        expect(rec.statements.some((s) => /auth_users"?\.?\*|select \*/.test(s))).toBe(false);
        // a read: no lock, no write
        expect(rec.statements.filter((s) => /for no key update|^update |^insert /.test(s))).toEqual(
          [],
        );
      } finally {
        await rec.pool.end();
      }
    }
  });

  it('listing writes nothing and removes nothing from view for others (owner snapshot unchanged)', async () => {
    const tables = ['memberships', 'audit_events', 'orgs'];
    const before = await snapshotAll(owner, tables);
    await door(orgId, ids.lo, (r) => r.members.list());
    expect(await snapshotAll(owner, tables)).toEqual(before);
  });
});

describe('N24 part 2 for members: a fault after the audit insert rolls back BOTH the change and the event', () => {
  beforeAll(async () => {
    await owner.query(`
      CREATE FUNCTION inject_member_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected fault after audit insert' USING ERRCODE = 'P0001'; END $$`);
  });

  const cases: {
    action: AuditAction;
    actor: OrgRole;
    target: OrgRole;
    run: (orgId: string) => Promise<unknown>;
  }[] = [
    {
      action: 'member.role_changed',
      actor: 'owner',
      target: 'member',
      run: (orgId) =>
        door(orgId, actorUser, (r) =>
          r.members.changeRole({ userId: targetUser, role: 'viewer', sessionCreatedAt: FRESH() }),
        ),
    },
    {
      action: 'member.removed',
      actor: 'owner',
      target: 'member',
      run: (orgId) =>
        door(orgId, actorUser, (r) =>
          r.members.remove({ userId: targetUser, sessionCreatedAt: FRESH() }),
        ),
    },
    {
      action: 'member.left',
      actor: 'member',
      target: 'viewer',
      run: (orgId) => door(orgId, actorUser, (r) => r.members.leave(), 'member:leave'),
    },
  ];

  it.each(cases)(
    '$action: control, then an immediate fault, then a fault deferred to COMMIT',
    async (c) => {
      const control = await world(c.actor, c.target);
      await c.run(control.orgId); // the same call succeeds without the fault, so a later failure is caused by it
      expect((await auditRows(control.orgId, c.action)).length).toBe(1);
      for (const deferred of [false, true]) {
        const w = await world(c.actor, c.target);
        await owner.query(
          deferred
            ? `CREATE CONSTRAINT TRIGGER inject_member AFTER INSERT ON audit_events DEFERRABLE INITIALLY DEFERRED
             FOR EACH ROW WHEN (NEW.action = '${c.action}') EXECUTE FUNCTION inject_member_fault()`
            : `CREATE TRIGGER inject_member AFTER INSERT ON audit_events FOR EACH ROW
             WHEN (NEW.action = '${c.action}') EXECUTE FUNCTION inject_member_fault()`,
        );
        try {
          const before = await stateOf(w.orgId);
          const error = await pgError(() => c.run(w.orgId));
          expect(error?.message, `${c.action} deferred=${String(deferred)}`).toMatch(
            /injected fault/,
          );
          expect(await stateOf(w.orgId)).toEqual(before);
        } finally {
          await owner.query('DROP TRIGGER inject_member ON audit_events');
        }
      }
    },
  );
});

describe('the lock timeout: OrgBusyError, not a raw 55P03, and nothing left behind', () => {
  async function holdOrgLock(orgId: string): Promise<{ release: () => Promise<void> }> {
    const holder = await owner.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM orgs WHERE id = $1 FOR NO KEY UPDATE', [orgId]);
    let released = false;
    return {
      release: async () => {
        if (released) return;
        released = true;
        await holder.query('ROLLBACK').finally(() => {
          holder.release();
        });
      },
    };
  }

  it('a mutation that cannot get the lock within memberLockTimeoutMs (400) fails with OrgBusyError after about that long', async () => {
    const quick = createDatabase(db.appUrl, { maxConnections: 2, memberLockTimeoutMs: 400 });
    const w = await world('owner', 'member');
    const holder = await holdOrgLock(w.orgId);
    // Named cap: if the timeout were not set, the holder is released after 5 s and the call then SUCCEEDS; the
    // assertion below turns that into "expected OrgBusyError, got a result after >= 5000 ms".
    const cap = setTimeout(() => void holder.release(), 5000);
    try {
      const before = await stateOf(w.orgId);
      const started = Date.now();
      let error: unknown;
      let resolved = false;
      try {
        await quick.withMember(
          { userId: actorUser, orgId: w.orgId, action: 'member:role_change' },
          (r) =>
            r.members.changeRole({ userId: targetUser, role: 'viewer', sessionCreatedAt: FRESH() }),
        );
        resolved = true;
      } catch (e) {
        error = e;
      }
      const elapsed = Date.now() - started;
      expect(resolved, `expected OrgBusyError, got a result after ${String(elapsed)} ms`).toBe(
        false,
      );
      expect(error).toBeInstanceOf(OrgBusyError);
      expect((error as OrgBusyError).code).toBe('org_busy');
      expect(elapsed).toBeGreaterThanOrEqual(350);
      expect(elapsed).toBeLessThan(5000);
      expect(await stateOf(w.orgId)).toEqual(before);
      // the timeout left no state: once the holder is gone the same call works
      await holder.release();
      await quick.withMember(
        { userId: actorUser, orgId: w.orgId, action: 'member:role_change' },
        (r) =>
          r.members.changeRole({ userId: targetUser, role: 'viewer', sessionCreatedAt: FRESH() }),
      );
      expect(await roleOf(w.orgId, targetUser)).toBe('viewer');
    } finally {
      clearTimeout(cap);
      await holder.release();
      await quick.close();
    }
  }, 20_000);

  it('the lock_timeout does not leak to the pooled connection (after success, last_owner and org_busy the setting is back to 0)', async () => {
    const single = new pg.Pool({ connectionString: db.appUrl, max: 1 });
    const setting = async (): Promise<{ pid: number; timeout: string }> => {
      const client = await single.connect();
      try {
        const { rows } = await client.query<{ pid: number; t: string }>(
          "SELECT pg_backend_pid() AS pid, current_setting('lock_timeout') AS t",
        );
        return { pid: rows[0]?.pid ?? -1, timeout: rows[0]?.t ?? '?' };
      } finally {
        client.release();
      }
    };
    try {
      const first = await setting();
      expect(first.timeout).toBe('0');
      const opts = { lockTimeoutMs: 400 };
      const w = await world('owner', 'member');
      await withMember(
        single,
        { userId: actorUser, orgId: w.orgId, action: 'member:role_change' },
        (r) =>
          r.members.changeRole({ userId: targetUser, role: 'viewer', sessionCreatedAt: FRESH() }),
        opts,
      );
      expect(await setting()).toEqual(first);
      // last_owner: a sole owner leaves
      const sole = newId();
      await owner.query('INSERT INTO orgs (id, slug, name) VALUES ($1, $2, $3)', [
        sole,
        `leak-${sole.slice(-8)}`,
        'Leak',
      ]);
      await seedMember(owner, sole, actorUser, 'owner');
      await expect(
        withMember(
          single,
          { userId: actorUser, orgId: sole, action: 'member:leave' },
          (r) => r.members.leave(),
          opts,
        ),
      ).rejects.toBeInstanceOf(LastOwnerError);
      expect(await setting()).toEqual(first);
      // org_busy. Named cap: without a lock_timeout the call would wait for ever, so the holder is released after 5 s and
      // the assertion below then fails with "expected OrgBusyError" instead of hanging the file.
      const holder = await holdOrgLock(w.orgId);
      const cap = setTimeout(() => void holder.release(), 5000);
      try {
        await expect(
          withMember(
            single,
            { userId: actorUser, orgId: w.orgId, action: 'member:leave' },
            (r) => r.members.leave(),
            opts,
          ),
        ).rejects.toBeInstanceOf(OrgBusyError);
      } finally {
        clearTimeout(cap);
        await holder.release();
      }
      expect(await setting()).toEqual(first);
    } finally {
      await single.end();
    }
  }, 20_000);
});

describe('S20: freshness is judged at the moment the lock is held, not at the start of the transaction', () => {
  it('control: a session 600 ms inside the window is fresh when the lock is free', async () => {
    const w = await world('owner', 'member');
    const created = new Date(Date.now() - (15 * 60 * 1000 - 600));
    await door(w.orgId, actorUser, (r) =>
      r.members.changeRole({ userId: targetUser, role: 'owner', sessionCreatedAt: created }),
    );
    expect(await roleOf(w.orgId, targetUser)).toBe('owner');
  });

  it('after waiting 1.2 s for the lock, the same session is stale: reauth_required (timing-based by construction)', async () => {
    const w = await world('owner', 'member');
    const created = new Date(Date.now() - (15 * 60 * 1000 - 600));
    const holder = await owner.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM orgs WHERE id = $1 FOR NO KEY UPDATE', [w.orgId]);
    const call = outcome(() =>
      door(w.orgId, actorUser, (r) =>
        r.members.changeRole({ userId: targetUser, role: 'owner', sessionCreatedAt: created }),
      ),
    );
    try {
      await waitForLockWaiters(appPoll, 1, 'the changeRole waits for the org lock');
      await new Promise((resolve) => setTimeout(resolve, 1200));
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expect(await call).toBe('reauth_required');
    expect(await roleOf(w.orgId, targetUser)).toBe('member');
    expect((await auditRows(w.orgId)).length).toBe(0);
  }, 20_000);
});

describe('a session dated in the FUTURE: tolerated up to 60 s of clock difference, stale beyond it (fails closed)', () => {
  it.each([
    ['30 s in the future', 30_000, 'ok'],
    ['120 s in the future', 120_000, 'reauth_required'],
    ['1 hour in the future', 3_600_000, 'reauth_required'],
  ])('owner grants owner with a session created %s: %s', async (_label, aheadMs, want) => {
    const w = await world('owner', 'member');
    const got = await outcome(() =>
      door(w.orgId, actorUser, (r) =>
        r.members.changeRole({
          userId: targetUser,
          role: 'owner',
          sessionCreatedAt: new Date(Date.now() + aheadMs),
        }),
      ),
    );
    expect(got).toBe(want);
    expect(await roleOf(w.orgId, targetUser)).toBe(want === 'ok' ? 'owner' : 'member');
  });
});

describe('the audit details carry ids and role names only', () => {
  it('no name or email of anyone appears in the member events', async () => {
    const w = await world('owner', 'member');
    await door(w.orgId, actorUser, (r) =>
      r.members.changeRole({ userId: targetUser, role: 'admin', sessionCreatedAt: FRESH() }),
    );
    await door(w.orgId, actorUser, (r) =>
      r.members.remove({ userId: targetUser, sessionCreatedAt: FRESH() }),
    );
    const rows = await auditRows(w.orgId);
    expect(rows.map((r) => r.action)).toEqual(['member.role_changed', 'member.removed']);
    const text = JSON.stringify(rows);
    expect(text).not.toMatch(/@example\.test/);
    expect(text).not.toMatch(/Test (actor|target|backup)/);
  });
});
