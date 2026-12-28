import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  readActiveMembersByUrl,
  readMembershipsByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import { assertSharedActorsIntact, openActors, provisionTarget, ROLES } from '../support/actors.js';
import type { Actors } from '../support/actors.js';
import { parseJson } from '../support/http.js';
import { listMembers, removeMember } from '../support/members-http.js';
import { BODY_LOG_PROBE_PATH, mountBodyLoggingProbe } from '../support/probe-routes.js';
import { addressBook, openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * GET /api/orgs/:orgId/members (M1-M8). The list is the only route that shows other people's data, so the questions are:
 * which keys, whose rows, which role sees an email, and whether an email can reach a log. Expected values come from an
 * owner-role read of the tables and from the literal oracle "owner and admin see emails", never from the code under test.
 */
let stack: Stack;
let actors: Actors;
const next = addressBook(33);

interface ListedMember {
  userId: string;
  name: string;
  email: string | null;
  role: string;
  joinedAt: string;
}
const membersOf = (res: Parameters<typeof parseJson>[0]): ListedMember[] =>
  (parseJson(res) as { members: ListedMember[] }).members;

beforeAll(async () => {
  stack = await openStack({
    mountRoutes: (app) => {
      mountBodyLoggingProbe(app, () => stack.logger);
    },
  });
  actors = await openActors(stack, 34);
});
afterAll(async () => {
  try {
    await assertSharedActorsIntact(stack, actors);
  } finally {
    await actors.close();
    await stack.close();
  }
});

describe('M1: exact key set, and who sees an email', () => {
  for (const role of ROLES) {
    it(`${role}: 200, five keys per member, emails ${role === 'owner' || role === 'admin' ? 'visible' : 'null'}`, async () => {
      const res = await listMembers(stack, actors.A.users[role], actors.A.orgId);
      expect(res.status).toBe(200);
      expect(Object.keys(parseJson(res) as object)).toEqual(['members']);
      const members = membersOf(res);
      expect(members).toHaveLength(4);
      const sees = role === 'owner' || role === 'admin';
      for (const m of members) {
        expect(Object.keys(m).sort(), 'keys').toEqual([
          'email',
          'joinedAt',
          'name',
          'role',
          'userId',
        ]);
        if (sees) {
          expect(typeof m.email, `${m.role} email`).toBe('string');
        } else {
          expect(m.email, `${m.role} email`).toBeNull();
        }
      }
      if (sees) {
        const byUser = new Map(
          ROLES.map((r) => [actors.A.users[r].userId, actors.A.users[r].email]),
        );
        for (const m of members) expect(m.email).toBe(byUser.get(m.userId));
      } else {
        // the raw text has no "@" at all: the check is on bytes, not on a parsed field
        expect(res.text).not.toContain('@');
      }
    });
  }

  it('control: the "@" check can fail (the same list as an owner does contain one)', async () => {
    const res = await listMembers(stack, actors.A.users.owner, actors.A.orgId);
    expect(res.text).toContain('@');
  });
});

describe('M2: only this org, and exactly the active memberships', () => {
  it('the list equals an owner-role read (same users, roles, order), and no org B identity appears', async () => {
    const res = await listMembers(stack, actors.A.users.owner, actors.A.orgId);
    const expected = await readActiveMembersByUrl(stack.db.ownerUrl, actors.A.orgId);
    expect(membersOf(res).map((m) => [m.userId, m.role])).toEqual(
      expected.map((r) => [r.userId, r.role]),
    );
    for (const role of ROLES) {
      const other = actors.B.users[role];
      expect(res.text).not.toContain(other.userId);
      expect(res.text).not.toContain(other.email);
    }
    const reverse = await listMembers(stack, actors.B.users.owner, actors.B.orgId);
    for (const role of ROLES) {
      expect(reverse.text).not.toContain(actors.A.users[role].userId);
    }
  });
});

describe('M3: a removed member leaves the list on the next request', () => {
  it('owner removes a disposable target; the next list no longer has them; the target row is soft-removed', async () => {
    const target = await provisionTarget(stack, actors.A, 'viewer', 'm3');
    const before = await listMembers(stack, actors.A.users.owner, actors.A.orgId);
    expect(membersOf(before).map((m) => m.userId)).toContain(target.userId);
    const removed = await removeMember(stack, actors.A.users.owner, actors.A.orgId, target.userId);
    expect(removed.status).toBe(200);
    const after = await listMembers(stack, actors.A.users.owner, actors.A.orgId);
    expect(membersOf(after).map((m) => m.userId)).not.toContain(target.userId);
    const rows = await readMembershipsByUrl(stack.db.ownerUrl, actors.A.orgId, target.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.removedAt).not.toBeNull();
  });
});

describe('M4: joinedAt is the membership created_at, and nothing internal is listed', () => {
  it('ISO instants equal the owner-role created_at; no membership id, creator or removal key', async () => {
    const res = await listMembers(stack, actors.A.users.owner, actors.A.orgId);
    const expected = await readActiveMembersByUrl(stack.db.ownerUrl, actors.A.orgId);
    const byUser = new Map(expected.map((r) => [r.userId, r.createdAt.toISOString()]));
    for (const m of membersOf(res)) {
      expect(m.joinedAt).toBe(byUser.get(m.userId));
    }
    for (const forbidden of ['membershipId', 'createdBy', 'removedAt', 'removedBy', 'orgId']) {
      expect(res.text, forbidden).not.toContain(`"${forbidden}"`);
    }
  });
});

describe('M5-M7: access', () => {
  it('M5: no session -> 401', async () => {
    const res = await stack.request({ path: `/api/orgs/${actors.A.orgId}/members` });
    expect(res.status).toBe(401);
  });

  it('M6: a non-member gets the answer of an unknown org (404, same body shape)', async () => {
    const foreign = await listMembers(stack, actors.A.users.owner, actors.B.orgId);
    const unknown = await listMembers(
      stack,
      actors.A.users.owner,
      '00000000-0000-4000-8000-0000000000aa',
    );
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(Object.keys((parseJson(foreign) as { error: object }).error).sort()).toEqual(
      Object.keys((parseJson(unknown) as { error: object }).error).sort(),
    );
  });

  it('M7: member and viewer can read the list (the action is held by every role)', async () => {
    for (const role of ['member', 'viewer'] as const) {
      const res = await listMembers(stack, actors.A.users[role], actors.A.orgId);
      expect(res.status, role).toBe(200);
    }
  });
});

describe('M8: no address in any log line (by marker and by key, with a positive control)', () => {
  it('after owner, admin, member and viewer each listed: no "email" key and no [email] marker in the capture', async () => {
    const start = stack.logs.lines.length;
    for (const role of ROLES) {
      const res = await listMembers(stack, actors.A.users[role], actors.A.orgId);
      expect(res.status).toBe(200);
    }
    const lines = stack.logs.lines.slice(start);
    const requests = lines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      // The logger scrubs the path value too (a 36 character id is a "long url-safe string"), so the exact path is not
      // searchable: match the method, the suffix and the 200 instead.
      .filter(
        (r) =>
          r.msg === 'request' &&
          r.method === 'GET' &&
          typeof r.path === 'string' &&
          r.path.endsWith('/members') &&
          r.status === 200,
      );
    expect(requests, 'no request line was captured: the check would pass on nothing').toHaveLength(
      4,
    );
    const joined = lines.join('\n');
    expect(joined).not.toContain('"email"');
    expect(joined).not.toContain('[email]');
    for (const role of ROLES) {
      const local = actors.A.users[role].email.split('@')[0] ?? '';
      expect(local.length).toBeGreaterThan(5);
      expect(joined, role).not.toContain(local);
    }
  });

  it('positive control: a route that logs an address DOES leave the [email] marker in the same capture', async () => {
    const start = stack.logs.lines.length;
    const res = await stack.json(
      'POST',
      BODY_LOG_PROBE_PATH,
      { contact: actors.A.users.owner.email },
      { from: next() },
    );
    expect(res.status).toBe(200);
    expect(stack.logs.lines.slice(start).join('\n')).toContain('[email]');
  });
});
