import { orgRoleSchema } from '@driftguard/core';
import type { MemberChange, MemberListItem } from '@driftguard/db';
import { z } from 'zod';

import { defineRoute } from '../http/define-route.js';

/**
 * The member routes (M2c-3). All four are org routes: the org is the PATH's and nothing else (I3, N17), `withMember` has
 * proved membership and the action before `run`, and the repositories it hands out are bound to that org. Every rule
 * about WHO may change WHOM (R0-R4), the fresh-session requirement, the org lock and the last-owner recount live in the
 * repository (M2c-2), not here: a handler only forwards the path's `userId`, the body's role and the principal's session
 * time, and builds the answer field by field.
 *
 * The three writes audit through the door (`member.role_changed`, `member.removed`, `member.left`, same transaction,
 * ADR 0017). Their bodies are strict: an org id, a user id or any other key in them is a 400. DELETE carries `{}` because
 * the CSRF guard requires a JSON content type on every non-safe method.
 *
 * A path `:userId` that is not a UUID is passed on as it is: the repository refuses it with the same 404 as an unknown
 * member, before it takes the lock (N15). Body validation runs first, as everywhere (the pipeline parses before `run`).
 */

/** One listed member, built field by field. `email` is always present: a string for owner/admin, `null` otherwise (A41). */
function memberItem(m: MemberListItem): object {
  return {
    userId: m.userId,
    name: m.name,
    email: m.email,
    role: m.role,
    joinedAt: m.joinedAt.toISOString(),
  };
}

/** The membership a change was applied to: ids and role only. */
function changed(member: MemberChange): object {
  return { userId: member.userId, role: member.role };
}

export const memberList = defineRoute({
  method: 'GET',
  path: '/api/orgs/:orgId/members',
  scope: 'org',
  action: 'member:read',
  run: async (_call, repos) => {
    const members = await repos.members.list();
    return { status: 200, body: { members: members.map(memberItem) } };
  },
});

export const memberRoleChange = defineRoute({
  method: 'PATCH',
  path: '/api/orgs/:orgId/members/:userId',
  scope: 'org',
  action: 'member:role_change',
  audit: 'member.role_changed',
  params: { userId: 'member' },
  body: z.strictObject({ role: orgRoleSchema }),
  run: async (call, repos) => {
    const result = await repos.members.changeRole({
      userId: call.params.userId ?? '',
      role: call.body.role,
      sessionCreatedAt: call.principal.sessionCreatedAt,
    });
    return { status: 200, body: { member: changed(result.member), changed: result.changed } };
  },
});

export const memberRemove = defineRoute({
  method: 'DELETE',
  path: '/api/orgs/:orgId/members/:userId',
  scope: 'org',
  action: 'member:remove',
  audit: 'member.removed',
  params: { userId: 'member' },
  body: z.strictObject({}),
  run: async (call, repos) => {
    const result = await repos.members.remove({
      userId: call.params.userId ?? '',
      sessionCreatedAt: call.principal.sessionCreatedAt,
    });
    return { status: 200, body: { member: changed(result.member) } };
  },
});

export const memberLeave = defineRoute({
  method: 'POST',
  path: '/api/orgs/:orgId/leave',
  scope: 'org',
  action: 'member:leave',
  audit: 'member.left',
  body: z.strictObject({}),
  run: async (_call, repos) => {
    const result = await repos.members.leave();
    return { status: 200, body: { member: changed(result.member) } };
  },
});
