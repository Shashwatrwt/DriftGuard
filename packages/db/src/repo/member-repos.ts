import {
  EMAIL_VISIBLE_ROLES,
  can,
  checkRemoval,
  checkRoleChange,
  isFreshSession,
  orgRoleSchema,
} from '@driftguard/core';
import type { OrgAction, OrgRole } from '@driftguard/core';
import { and, count, eq, isNull, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import {
  ConflictError,
  ForbiddenError,
  FreshSessionRequiredError,
  LastOwnerError,
  NotFoundError,
  ValidationError,
} from '../errors.js';
import { DEFAULT_MEMBER_LOCK_TIMEOUT_MS } from '../limits.js';
import { memberships, orgs } from '../schema/index.js';
import { lockOrgForMembershipChange } from '../tenant/with-tenant.js';
import type { TenantTx } from '../tenant/with-tenant.js';
import { emitAudit } from './audit-emit.js';
import { buildRepos } from './build-repos.js';
import { guard, parse } from './helpers.js';
import {
  changeRoleInput,
  removeMemberInput,
  updateOrgInput,
  updateProjectInput,
} from './inputs.js';
import type { MemberContext, MemberRepo, MemberRepos } from './types.js';

type ProjectField = 'name' | 'gatePolicy' | 'archived';

export interface MemberReposOptions {
  /** `lock_timeout` for the per-org membership lock, in ms. Default `DEFAULT_MEMBER_LOCK_TIMEOUT_MS`. */
  readonly lockTimeoutMs?: number;
}

const userIdSchema = z.uuid();
const memberRowSchema = z.object({
  user_id: z.string(),
  name: z.string(),
  email: z.string().optional(),
  role: orgRoleSchema,
  joined_ms: z.number(),
});

/** What a member mutation needs from the org lock onward: the DB clock, and the actor as it is NOW. */
interface Standing {
  readonly now: Date;
  readonly actorRowId: string;
  readonly actorUserId: string;
  readonly actorRole: OrgRole;
}

/**
 * The `members` repository (M2c-2, ADR 0017 items 39+). EVERY mutation follows one order:
 *   1. validate input (no database access) and refuse a malformed user id as NotFound;
 *   2. take the per-org lock (`FOR NO KEY UPDATE` on the org row, with `lock_timeout`), FIRST and unconditionally;
 *   3. read the database clock (`clock_timestamp()`), so freshness is judged while the lock is held;
 *   4. re-read the ACTOR and re-check the method's own permission against that role (the door's read may be stale);
 *   5. read the TARGET (an active row of this org), apply the pure rules of core (`member-rules`);
 *   6. write with a compare-and-set on the role that was read;
 *   7. recount the active owners: none left means `LastOwnerError` and the whole transaction rolls back;
 *   8. write the audit event in the same transaction.
 * Why the lock is unconditional: one code path with no pre-lock classification, and the actor re-verification applies to
 * every mutation. With the compare-and-set the lock is not what protects the owner count; it is defence in depth.
 */
function buildMembersRepo(
  tx: TenantTx,
  orgId: string,
  member: MemberContext,
  lockTimeoutMs: number,
): MemberRepo {
  const actor = member.actor;

  const readActive = async (userId: string) => {
    const rows = await tx
      .select({ id: memberships.id, userId: memberships.userId, role: memberships.role })
      .from(memberships)
      .where(
        and(
          eq(memberships.orgId, orgId),
          eq(memberships.userId, userId),
          isNull(memberships.removedAt),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (row === undefined) return undefined;
    return { id: row.id, userId: row.userId, role: orgRoleSchema.parse(row.role) };
  };

  /** Steps 2-4. */
  const lockAndVerifyActor = async (action: OrgAction): Promise<Standing> => {
    await lockOrgForMembershipChange(tx, orgId, lockTimeoutMs);
    const clock = await tx.execute(
      sql`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms`,
    );
    const now = new Date(Number(clock.rows[0]?.ms));
    const me = await readActive(member.userId);
    if (me === undefined) throw new NotFoundError('org');
    if (!can(me.role, action)) throw new ForbiddenError(action);
    return { now, actorRowId: me.id, actorUserId: me.userId, actorRole: me.role };
  };

  /** Steps 6-7: the CAS write, then the owner recount. `set` is the column change; the row must still be what we read. */
  const writeAndRecount = async (
    row: { id: string; role: OrgRole },
    set: { role: OrgRole } | { removedAt: SQL; removedBy: string },
  ): Promise<void> => {
    const updated = await tx
      .update(memberships)
      .set(set)
      .where(
        and(
          eq(memberships.orgId, orgId),
          eq(memberships.id, row.id),
          isNull(memberships.removedAt),
          eq(memberships.role, row.role),
        ),
      )
      .returning({ id: memberships.id });
    if (updated.length !== 1) throw new ConflictError('the membership changed concurrently');
    const [owners] = await tx
      .select({ n: count() })
      .from(memberships)
      .where(
        and(
          eq(memberships.orgId, orgId),
          eq(memberships.role, 'owner'),
          isNull(memberships.removedAt),
        ),
      );
    if ((owners?.n ?? 0) < 1) throw new LastOwnerError();
  };

  const targetOf = async (userId: string) => {
    const target = await readActive(userId);
    if (target === undefined) throw new NotFoundError('member');
    return target;
  };
  /** A path parameter is untrusted: a malformed id is the same NotFound as an unknown one, before any statement. */
  const refuseMalformedUserId = (raw: unknown): void => {
    const id =
      typeof raw === 'object' && raw !== null ? (raw as { userId?: unknown }).userId : undefined;
    if (typeof id === 'string' && !userIdSchema.safeParse(id).success)
      throw new NotFoundError('member');
  };

  return {
    list: () =>
      guard(async () => {
        if (!can(member.role, 'member:read')) throw new ForbiddenError('member:read');
        // Two statement shapes, chosen by the role the door verified in this transaction. The member/viewer shape does
        // not select the email column at all (it is not fetched and nulled afterwards).
        const withEmail = EMAIL_VISIBLE_ROLES.includes(member.role);
        const result = await tx.execute(
          withEmail
            ? sql`SELECT m."user_id", u."name", u."email", m."role",
                         (extract(epoch FROM m."created_at") * 1000)::float8 AS joined_ms
                  FROM "memberships" m JOIN "auth_users" u ON u."id" = m."user_id"
                  WHERE m."org_id" = ${orgId} AND m."removed_at" IS NULL
                  ORDER BY m."created_at", m."id"`
            : sql`SELECT m."user_id", u."name", m."role",
                         (extract(epoch FROM m."created_at") * 1000)::float8 AS joined_ms
                  FROM "memberships" m JOIN "auth_users" u ON u."id" = m."user_id"
                  WHERE m."org_id" = ${orgId} AND m."removed_at" IS NULL
                  ORDER BY m."created_at", m."id"`,
        );
        return result.rows.map((raw) => {
          const row = memberRowSchema.parse(raw);
          return {
            userId: row.user_id,
            name: row.name,
            email: withEmail ? (row.email ?? null) : null,
            role: row.role,
            joinedAt: new Date(row.joined_ms),
          };
        });
      }),

    changeRole: (raw) =>
      guard(async () => {
        refuseMalformedUserId(raw);
        const input = parse(changeRoleInput, raw);
        const me = await lockAndVerifyActor('member:role_change');
        const target = await targetOf(input.userId);
        const verdict = checkRoleChange({
          actor: me.actorRole,
          target: target.role,
          to: input.role,
          self: target.userId === me.actorUserId,
          fresh: isFreshSession(input.sessionCreatedAt, me.now),
        });
        if (verdict === 'forbidden') throw new ForbiddenError('member:role_change');
        if (verdict === 'reauth_required') throw new FreshSessionRequiredError();
        if (target.role === input.role) {
          return { member: { userId: target.userId, role: target.role }, changed: false };
        }
        await writeAndRecount(target, { role: input.role });
        await emitAudit(tx, {
          orgId,
          actor,
          action: 'member.role_changed',
          targetType: 'member',
          targetId: target.id,
          details: { userId: target.userId, from: target.role, to: input.role },
        });
        return { member: { userId: target.userId, role: input.role }, changed: true };
      }),

    remove: (raw) =>
      guard(async () => {
        refuseMalformedUserId(raw);
        const input = parse(removeMemberInput, raw);
        const me = await lockAndVerifyActor('member:remove');
        const target = await targetOf(input.userId);
        const verdict = checkRemoval({
          actor: me.actorRole,
          target: target.role,
          self: target.userId === me.actorUserId,
          fresh: isFreshSession(input.sessionCreatedAt, me.now),
        });
        if (verdict === 'forbidden') throw new ForbiddenError('member:remove');
        if (verdict === 'reauth_required') throw new FreshSessionRequiredError();
        await writeAndRecount(target, { removedAt: sql`now()`, removedBy: actor });
        await emitAudit(tx, {
          orgId,
          actor,
          action: 'member.removed',
          targetType: 'member',
          targetId: target.id,
          details: { userId: target.userId, role: target.role },
        });
        return { member: { userId: target.userId, role: target.role } };
      }),

    leave: () =>
      guard(async () => {
        const me = await lockAndVerifyActor('member:leave');
        const self = { id: me.actorRowId, role: me.actorRole };
        await writeAndRecount(self, { removedAt: sql`now()`, removedBy: actor });
        await emitAudit(tx, {
          orgId,
          actor,
          action: 'member.left',
          targetType: 'member',
          targetId: me.actorRowId,
          details: { userId: me.actorUserId, role: me.actorRole },
        });
        return { member: { userId: me.actorUserId, role: me.actorRole } };
      }),
  };
}

/**
 * The repositories `withMember` hands out (ADR 0017 item 32, M2c-1). Reads and every method not named here are the base
 * repositories, unchanged. The org-scoped WRITES that have an audit action write their `audit_events` row on the SAME
 * transaction and with the actor `withMember` verified (I4): the caller cannot forget the row, cannot name another actor,
 * and a failure of either statement rolls back both. The same method names on `withTenant` repositories (workers, M1
 * fixtures) do NOT audit; the generated test in `member-repos-audit.test.ts` lists every write method of this door and
 * fails for one that is neither audited nor explicitly pending.
 *
 * Audit details carry ids and field NAMES only, never a value (§3.3 "never content"): a rename is visible as
 * `fields: ['name']`, not as the new name.
 */
export function buildMemberRepos(
  tx: TenantTx,
  orgId: string,
  member: MemberContext,
  options: MemberReposOptions = {},
): MemberRepos {
  const base = buildRepos(tx, orgId);
  const actor = member.actor;

  return {
    ...base,
    orgs: {
      ...base.orgs,
      update: (raw) =>
        guard(async () => {
          const patch = parse(updateOrgInput, raw);
          const [row] = await tx
            .update(orgs)
            .set({ name: patch.name })
            .where(eq(orgs.id, orgId))
            .returning();
          if (row === undefined) throw new NotFoundError('org', orgId);
          await emitAudit(tx, {
            orgId,
            actor,
            action: 'org.updated',
            targetType: 'org',
            targetId: orgId,
            details: { fields: ['name'] },
          });
          return row;
        }),
    },
    projects: {
      ...base.projects,
      create: (raw) =>
        guard(async () => {
          const project = await base.projects.create(raw);
          await emitAudit(tx, {
            orgId,
            actor,
            action: 'project.created',
            targetType: 'project',
            targetId: project.id,
            details: { slug: project.slug },
          });
          return project;
        }),
      update: (id, raw) =>
        guard(async () => {
          const patch = parse(updateProjectInput, raw);
          // Canonical order, so the same patch always yields the same details. `undefined` is "not part of this patch".
          const fields: ProjectField[] = [];
          if (patch.name !== undefined) fields.push('name');
          if (patch.gatePolicy !== undefined) fields.push('gatePolicy');
          if (patch.archivedAt !== undefined) fields.push('archived');
          if (fields.length === 0) throw new ValidationError('an update needs at least one field');
          // The base update filters on org and id (and RLS does too); a row that is not ours is a NotFoundError BEFORE
          // any audit row is written.
          const project = await base.projects.update(id, raw);
          await emitAudit(tx, {
            orgId,
            actor,
            action: 'project.updated',
            targetType: 'project',
            targetId: project.id,
            details: fields.includes('archived')
              ? { fields, archived: patch.archivedAt !== null }
              : { fields },
          });
          return project;
        }),
    },
    members: buildMembersRepo(
      tx,
      orgId,
      member,
      options.lockTimeoutMs ?? DEFAULT_MEMBER_LOCK_TIMEOUT_MS,
    ),
  };
}
