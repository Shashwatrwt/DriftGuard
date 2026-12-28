import { can } from '@driftguard/core';
import type { OrgAction, OrgRole } from '@driftguard/core';
import { orgRoleSchema } from '@driftguard/core';
import { and, eq, isNull } from 'drizzle-orm';
import type { Pool } from 'pg';
import { z } from 'zod';

import { ForbiddenError, NotFoundError } from '../errors.js';
import { buildMemberRepos } from '../repo/member-repos.js';
import type { MemberContext, MemberRepos } from '../repo/types.js';
import { memberships } from '../schema/index.js';
import { withTenantUser } from './with-tenant.js';

export interface WithMemberInput {
  readonly userId: string;
  readonly orgId: string;
  readonly action: OrgAction;
}

const orgIdSchema = z.uuid();

/**
 * The single door to an org's data for an authenticated caller (M2 spec §4.1 step 4). ONE transaction:
 *  1. a malformed `orgId` is `NotFoundError`, before any query (a request path is untrusted input; never a 500);
 *  2. the caller's ACTIVE membership is read from the database, now, in this transaction (I1: nothing is cached, no
 *     role comes from a session, cookie or `Principal`). No row: `NotFoundError`, the same error for a stranger's org,
 *     an unknown org and a removed member, so the response cannot tell them apart (T10);
 *  3. `can(role, action)` is false: `ForbiddenError`, and `fn` is not run;
 *  4. only now are the repositories built and `fn` run (I3: the tenant is the org of a VERIFIED membership).
 * `withTenantUser` sets `app.org_id` and `app.user_id` transaction-locally. This module never calls `set_config`.
 */
export async function withMember<T>(
  pool: Pool,
  input: WithMemberInput,
  fn: (repos: MemberRepos, member: MemberContext) => Promise<T>,
  options: { readonly lockTimeoutMs?: number } = {},
): Promise<T> {
  if (!orgIdSchema.safeParse(input.orgId).success) throw new NotFoundError('org');
  const { orgId, userId, action } = input;
  return withTenantUser(pool, orgId, userId, async (tx) => {
    const rows = await tx
      .select({ role: memberships.role })
      .from(memberships)
      .where(
        and(
          eq(memberships.orgId, orgId),
          eq(memberships.userId, userId),
          isNull(memberships.removedAt),
        ),
      )
      .limit(1);
    const found = rows[0];
    if (found === undefined) throw new NotFoundError('org');
    // The CHECK constraint keeps `role` inside the enum; parsing keeps it a typed value without a cast.
    const role: OrgRole = orgRoleSchema.parse(found.role);
    if (!can(role, action)) throw new ForbiddenError(action);
    const actor = `user:${userId}`;
    // I4: the repositories of this door audit their own writes, with this verified actor (ADR 0017 item 32).
    const member: MemberContext = { role, actor, userId };
    return fn(buildMemberRepos(tx, orgId, member, options), member);
  });
}
