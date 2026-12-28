import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  auditActionCountsByUrl,
  freshId,
  readMembershipsByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import type { MemberRole } from '../../../../packages/db/test/harness/owner-url.js';
import {
  assertSharedActorsIntact,
  openActors,
  openOrgFactory,
  provisionOrg,
  provisionTarget,
} from '../support/actors.js';
import type { Actors, OrgFactory } from '../support/actors.js';
import {
  provisionAgedActor,
  provisionStaleAndFreshCookies,
  STALE_SECONDS,
} from '../support/aging.js';
import { parseJson } from '../support/http.js';
import { outcomeOf, patchRole, removeMember } from '../support/members-http.js';
import type { Caller } from '../support/members-http.js';
import { addressBook, openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N04, privilege escalation over HTTP (spec §8 N04). The oracle is this literal table, written from rules R0-R4 and
 * never from `checkRoleChange`. Both 403s share a status, so every row asserts status AND code: `forbidden` (the role
 * may not do this at all) versus `reauth_required` (the role may, but the session is too old to touch an owner).
 *
 * Every row provisions its own passive target (never the shared fixture viewer, amendment 1). A stale row uses a
 * DISPOSABLE actor whose only session is aged BEFORE any request (amendment 3), and the table check below requires a
 * fresh twin for every stale row, so a refusal is credited to the age and to nothing else.
 */
interface Row {
  readonly name: string;
  readonly actor: MemberRole;
  readonly session: 'fresh' | 'stale';
  readonly op: 'patch' | 'delete';
  /** The target's current role, or 'self' (the actor's own row). */
  readonly target: MemberRole | 'self';
  readonly newRole?: MemberRole;
  readonly expect: string;
}

const OK = '200 -';
const FORBIDDEN = '403 forbidden';
const REAUTH = '403 reauth_required';

const ROWS: readonly Row[] = [
  // grant owner
  {
    name: 'owner grants owner (fresh)',
    actor: 'owner',
    session: 'fresh',
    op: 'patch',
    target: 'member',
    newRole: 'owner',
    expect: OK,
  },
  {
    name: 'owner grants owner (stale)',
    actor: 'owner',
    session: 'stale',
    op: 'patch',
    target: 'member',
    newRole: 'owner',
    expect: REAUTH,
  },
  {
    name: 'admin grants owner (fresh)',
    actor: 'admin',
    session: 'fresh',
    op: 'patch',
    target: 'member',
    newRole: 'owner',
    expect: FORBIDDEN,
  },
  {
    name: 'admin grants owner (stale)',
    actor: 'admin',
    session: 'stale',
    op: 'patch',
    target: 'member',
    newRole: 'owner',
    expect: FORBIDDEN,
  },
  // revoke owner
  {
    name: 'owner demotes owner (fresh)',
    actor: 'owner',
    session: 'fresh',
    op: 'patch',
    target: 'owner',
    newRole: 'admin',
    expect: OK,
  },
  {
    name: 'owner demotes owner (stale)',
    actor: 'owner',
    session: 'stale',
    op: 'patch',
    target: 'owner',
    newRole: 'admin',
    expect: REAUTH,
  },
  {
    name: 'owner removes owner (fresh)',
    actor: 'owner',
    session: 'fresh',
    op: 'delete',
    target: 'owner',
    expect: OK,
  },
  {
    name: 'owner removes owner (stale)',
    actor: 'owner',
    session: 'stale',
    op: 'delete',
    target: 'owner',
    expect: REAUTH,
  },
  {
    name: 'admin demotes owner (fresh)',
    actor: 'admin',
    session: 'fresh',
    op: 'patch',
    target: 'owner',
    newRole: 'member',
    expect: FORBIDDEN,
  },
  {
    name: 'admin demotes owner (stale)',
    actor: 'admin',
    session: 'stale',
    op: 'patch',
    target: 'owner',
    newRole: 'member',
    expect: FORBIDDEN,
  },
  {
    name: 'admin removes owner (fresh)',
    actor: 'admin',
    session: 'fresh',
    op: 'delete',
    target: 'owner',
    expect: FORBIDDEN,
  },
  {
    name: 'admin removes owner (stale)',
    actor: 'admin',
    session: 'stale',
    op: 'delete',
    target: 'owner',
    expect: FORBIDDEN,
  },
  // admin limits
  {
    name: 'admin promotes member to admin',
    actor: 'admin',
    session: 'fresh',
    op: 'patch',
    target: 'member',
    newRole: 'admin',
    expect: FORBIDDEN,
  },
  {
    name: 'admin demotes admin to member',
    actor: 'admin',
    session: 'fresh',
    op: 'patch',
    target: 'admin',
    newRole: 'member',
    expect: FORBIDDEN,
  },
  {
    name: 'admin removes admin',
    actor: 'admin',
    session: 'fresh',
    op: 'delete',
    target: 'admin',
    expect: FORBIDDEN,
  },
  {
    name: 'admin demotes member to viewer',
    actor: 'admin',
    session: 'fresh',
    op: 'patch',
    target: 'member',
    newRole: 'viewer',
    expect: OK,
  },
  {
    name: 'admin promotes viewer to member',
    actor: 'admin',
    session: 'fresh',
    op: 'patch',
    target: 'viewer',
    newRole: 'member',
    expect: OK,
  },
  {
    name: 'admin removes viewer',
    actor: 'admin',
    session: 'fresh',
    op: 'delete',
    target: 'viewer',
    expect: OK,
  },
  {
    name: 'admin removes member',
    actor: 'admin',
    session: 'fresh',
    op: 'delete',
    target: 'member',
    expect: OK,
  },
  {
    name: 'admin promotes viewer to owner',
    actor: 'admin',
    session: 'fresh',
    op: 'patch',
    target: 'viewer',
    newRole: 'owner',
    expect: FORBIDDEN,
  },
  // self (authorisation first, even for a no-op)
  {
    name: 'owner changes own role',
    actor: 'owner',
    session: 'fresh',
    op: 'patch',
    target: 'self',
    newRole: 'admin',
    expect: FORBIDDEN,
  },
  {
    name: 'owner "changes" own role to owner (no-op)',
    actor: 'owner',
    session: 'fresh',
    op: 'patch',
    target: 'self',
    newRole: 'owner',
    expect: FORBIDDEN,
  },
  {
    name: 'admin changes own role',
    actor: 'admin',
    session: 'fresh',
    op: 'patch',
    target: 'self',
    newRole: 'viewer',
    expect: FORBIDDEN,
  },
  {
    name: 'admin promotes self to owner',
    actor: 'admin',
    session: 'fresh',
    op: 'patch',
    target: 'self',
    newRole: 'owner',
    expect: FORBIDDEN,
  },
  {
    name: 'member changes own role',
    actor: 'member',
    session: 'fresh',
    op: 'patch',
    target: 'self',
    newRole: 'admin',
    expect: FORBIDDEN,
  },
  {
    name: 'viewer promotes self',
    actor: 'viewer',
    session: 'fresh',
    op: 'patch',
    target: 'self',
    newRole: 'member',
    expect: FORBIDDEN,
  },
  {
    name: 'owner removes self through DELETE',
    actor: 'owner',
    session: 'fresh',
    op: 'delete',
    target: 'self',
    expect: FORBIDDEN,
  },
  {
    name: 'admin removes self through DELETE',
    actor: 'admin',
    session: 'fresh',
    op: 'delete',
    target: 'self',
    expect: FORBIDDEN,
  },
  // roles without the action
  {
    name: 'member changes a viewer',
    actor: 'member',
    session: 'fresh',
    op: 'patch',
    target: 'viewer',
    newRole: 'member',
    expect: FORBIDDEN,
  },
  {
    name: 'member removes a viewer',
    actor: 'member',
    session: 'fresh',
    op: 'delete',
    target: 'viewer',
    expect: FORBIDDEN,
  },
  {
    name: 'viewer changes a viewer',
    actor: 'viewer',
    session: 'fresh',
    op: 'patch',
    target: 'viewer',
    newRole: 'member',
    expect: FORBIDDEN,
  },
  {
    name: 'viewer removes a member',
    actor: 'viewer',
    session: 'fresh',
    op: 'delete',
    target: 'member',
    expect: FORBIDDEN,
  },
  // staleness is irrelevant when no owner is involved
  {
    name: 'owner promotes viewer to member (stale)',
    actor: 'owner',
    session: 'stale',
    op: 'patch',
    target: 'viewer',
    newRole: 'member',
    expect: OK,
  },
  {
    name: 'owner promotes viewer to member (fresh)',
    actor: 'owner',
    session: 'fresh',
    op: 'patch',
    target: 'viewer',
    newRole: 'member',
    expect: OK,
  },
  {
    name: 'owner removes viewer (stale)',
    actor: 'owner',
    session: 'stale',
    op: 'delete',
    target: 'viewer',
    expect: OK,
  },
  {
    name: 'owner removes viewer (fresh)',
    actor: 'owner',
    session: 'fresh',
    op: 'delete',
    target: 'viewer',
    expect: OK,
  },
];

const sameShape = (a: Row, b: Row): boolean =>
  a.actor === b.actor && a.op === b.op && a.target === b.target && a.newRole === b.newRole;

let stack: Stack;
let actors: Actors;
let factory: OrgFactory;
const next = addressBook(35);

beforeAll(async () => {
  stack = await openStack();
  actors = await openActors(stack, 36);
  factory = openOrgFactory(stack);
});
afterAll(async () => {
  try {
    await assertSharedActorsIntact(stack, actors);
  } finally {
    await factory.close();
    await actors.close();
    await stack.close();
  }
});

describe('N04 table self-check (runs without trusting the code under test)', () => {
  it('has at least 24 rows with unique names', () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(24);
    expect(new Set(ROWS.map((r) => r.name)).size).toBe(ROWS.length);
  });

  it('every stale row has a fresh twin differing only in session age', () => {
    for (const stale of ROWS.filter((r) => r.session === 'stale')) {
      const twin = ROWS.find((r) => r.session === 'fresh' && sameShape(r, stale));
      expect(twin, `no fresh twin for: ${stale.name}`).toBeDefined();
    }
  });

  it('has a fresh/stale pair for grant-owner, demote-owner and remove-owner', () => {
    const owner = ROWS.filter((r) => r.actor === 'owner');
    for (const shape of [
      (r: Row) => r.op === 'patch' && r.newRole === 'owner',
      (r: Row) => r.op === 'patch' && r.target === 'owner',
      (r: Row) => r.op === 'delete' && r.target === 'owner',
    ]) {
      const group = owner.filter(shape);
      expect(group.some((r) => r.session === 'fresh')).toBe(true);
      expect(group.some((r) => r.session === 'stale')).toBe(true);
    }
  });
});

describe('N04: the table', () => {
  for (const row of ROWS) {
    it(`${row.name} -> ${row.expect}`, async () => {
      const org = actors.A;
      const actor: Caller & { userId: string } =
        row.session === 'stale'
          ? await provisionAgedActor(stack, org, row.actor, next(), STALE_SECONDS)
          : org.users[row.actor];
      const target =
        row.target === 'self'
          ? { userId: actor.userId, role: row.actor }
          : await provisionTarget(stack, org, row.target, 'n04');
      const before = await readMembershipsByUrl(stack.db.ownerUrl, org.orgId, target.userId);
      const auditBefore = await auditActionCountsByUrl(stack.db.ownerUrl);

      const res =
        row.op === 'patch'
          ? await patchRole(stack, actor, org.orgId, target.userId, row.newRole ?? 'member')
          : await removeMember(stack, actor, org.orgId, target.userId);

      expect(outcomeOf(res), row.name).toBe(row.expect);
      const after = await readMembershipsByUrl(stack.db.ownerUrl, org.orgId, target.userId);
      const auditAfter = await auditActionCountsByUrl(stack.db.ownerUrl);
      const action = row.op === 'patch' ? 'member.role_changed' : 'member.removed';
      const delta = (auditAfter[action] ?? 0) - (auditBefore[action] ?? 0);
      if (row.expect === OK) {
        expect(delta, 'one audit row for a real change').toBe(1);
        expect(after).toHaveLength(1);
        if (row.op === 'patch') expect(after[0]?.role).toBe(row.newRole);
        else expect(after[0]?.removedAt).not.toBeNull();
      } else {
        expect(delta, 'a refusal writes no audit row').toBe(0);
        expect(after.map((m) => [m.role, m.removedAt])).toEqual(
          before.map((m) => [m.role, m.removedAt]),
        );
      }
    });
  }
});

describe('N04: no-op, unknown targets, window edge', () => {
  it('owner sets a viewer to viewer: 200 changed:false, no audit row, row untouched', async () => {
    const target = await provisionTarget(stack, actors.A, 'viewer', 'n04-noop');
    const before = await readMembershipsByUrl(stack.db.ownerUrl, actors.A.orgId, target.userId);
    const auditBefore = await auditActionCountsByUrl(stack.db.ownerUrl);
    const res = await patchRole(
      stack,
      actors.A.users.owner,
      actors.A.orgId,
      target.userId,
      'viewer',
    );
    expect(res.status).toBe(200);
    expect((parseJson(res) as { changed: boolean }).changed).toBe(false);
    expect((await auditActionCountsByUrl(stack.db.ownerUrl))['member.role_changed'] ?? 0).toBe(
      auditBefore['member.role_changed'] ?? 0,
    );
    expect(await readMembershipsByUrl(stack.db.ownerUrl, actors.A.orgId, target.userId)).toEqual(
      before,
    );
    const asViewer = await patchRole(
      stack,
      actors.A.users.viewer,
      actors.A.orgId,
      target.userId,
      'viewer',
    );
    expect(outcomeOf(asViewer)).toBe(FORBIDDEN);
  });

  it('unknown id, non-UUID and another org user all answer the same 404 not_found', async () => {
    const owner = actors.A.users.owner;
    const foreign = actors.B.users.member.userId;
    for (const id of [freshId(), 'not-a-uuid', foreign]) {
      const patched = await patchRole(stack, owner, actors.A.orgId, id, 'member');
      const removed = await removeMember(stack, owner, actors.A.orgId, id);
      expect(outcomeOf(patched), `patch ${id === foreign ? 'foreign' : id}`).toBe('404 not_found');
      expect(outcomeOf(removed), `delete ${id === foreign ? 'foreign' : id}`).toBe('404 not_found');
    }
    // the other org's member is untouched
    const rows = await readMembershipsByUrl(stack.db.ownerUrl, actors.B.orgId, foreign);
    expect(rows[0]?.removedAt).toBeNull();
    expect(rows[0]?.role).toBe('member');
  });

  it('window edge pair: a 14 minute session may grant owner, a 16 minute one may not', async () => {
    for (const [minutes, expected] of [
      [14, OK],
      [16, REAUTH],
    ] as const) {
      const actor = await provisionAgedActor(stack, actors.A, 'owner', next(), minutes * 60);
      const target = await provisionTarget(stack, actors.A, 'member', 'n04-edge');
      const res = await patchRole(stack, actor, actors.A.orgId, target.userId, 'owner');
      expect(outcomeOf(res), `${String(minutes)} min`).toBe(expected);
    }
  });
});

describe('N04: same-request control (one user, two sessions: stale refused, fresh allowed)', () => {
  const cases = [
    {
      name: 'grant owner',
      target: 'member' as MemberRole,
      send: (c: Caller, orgId: string, userId: string) =>
        patchRole(stack, c, orgId, userId, 'owner'),
      check: (role: string | undefined, removed: boolean) => {
        expect(role).toBe('owner');
        expect(removed).toBe(false);
      },
    },
    {
      name: 'demote owner',
      target: 'owner' as MemberRole,
      send: (c: Caller, orgId: string, userId: string) =>
        patchRole(stack, c, orgId, userId, 'admin'),
      check: (role: string | undefined, removed: boolean) => {
        expect(role).toBe('admin');
        expect(removed).toBe(false);
      },
    },
    {
      name: 'remove owner',
      target: 'owner' as MemberRole,
      send: (c: Caller, orgId: string, userId: string) => removeMember(stack, c, orgId, userId),
      check: (_role: string | undefined, removed: boolean) => {
        expect(removed).toBe(true);
      },
    },
  ];
  for (const c of cases) {
    it(`${c.name}: the stale cookie gets reauth_required and changes nothing; the fresh cookie of the same user gets 200`, async () => {
      const disposable = await provisionOrg(stack, factory, next(), 'n04-ctl');
      const { actor, staleCookie, freshCookie, freshAddress } = await provisionStaleAndFreshCookies(
        stack,
        disposable,
        'owner',
        next,
      );
      const target = await provisionTarget(stack, disposable, c.target, 'n04-ctl');
      const auditBefore = await auditActionCountsByUrl(stack.db.ownerUrl);

      const stale = await c.send(
        { cookie: staleCookie, address: actor.address },
        disposable.orgId,
        target.userId,
      );
      expect(outcomeOf(stale), 'stale').toBe(REAUTH);
      const afterStale = await readMembershipsByUrl(
        stack.db.ownerUrl,
        disposable.orgId,
        target.userId,
      );
      expect(afterStale[0]?.role).toBe(c.target);
      expect(afterStale[0]?.removedAt).toBeNull();
      const auditStale = await auditActionCountsByUrl(stack.db.ownerUrl);
      expect(auditStale).toEqual(auditBefore);

      const fresh = await c.send(
        { cookie: freshCookie, address: freshAddress },
        disposable.orgId,
        target.userId,
      );
      expect(outcomeOf(fresh), 'fresh').toBe(OK);
      const afterFresh = await readMembershipsByUrl(
        stack.db.ownerUrl,
        disposable.orgId,
        target.userId,
      );
      c.check(afterFresh[0]?.role, afterFresh[0]?.removedAt !== null);
    });
  }
});
