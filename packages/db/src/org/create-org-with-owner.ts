import { AUDIT_DETAILS } from '@driftguard/core';
import type { AuditAction, AuditDetails } from '@driftguard/core';
import type { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';

import { guard, parse } from '../repo/helpers.js';
import { createOrgInput, idSchema } from '../repo/inputs.js';
import type { CreateOrgInput } from '../repo/types.js';
import { auditEvents, memberships, orgs } from '../schema/index.js';
import { withTenantUser } from '../tenant/with-tenant.js';
import type { TenantTx } from '../tenant/with-tenant.js';

export interface CreateOrgWithOwnerResult {
  orgId: string;
  membershipId: string;
}

/**
 * Test seam only: NOT part of the public `Database` type. A test can force an id collision to prove that the
 * `orgs` primary key (layer 2) stops the whole transaction before any membership is written.
 */
export interface CreateOrgWithOwnerInternal {
  generateId?: () => string;
}

async function audit<A extends AuditAction>(
  tx: TenantTx,
  row: {
    orgId: string;
    actor: string;
    action: A;
    targetType: string;
    targetId: string;
    details: AuditDetails<A>;
  },
): Promise<void> {
  // Validate at the boundary even though the caller is ours: a details shape that carries an email never
  // reaches the table (strict schema per action, M2 spec §3.3).
  const details: unknown = AUDIT_DETAILS[row.action].parse(row.details);
  await tx.insert(auditEvents).values({
    orgId: row.orgId,
    id: uuidv7(),
    actor: row.actor,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    details,
  });
}

/**
 * Creates an org and makes `userId` its first owner, in ONE transaction (M2 spec §3.4, T5, ADR 0016).
 *
 * Three independent layers keep this from adding a membership to an EXISTING org:
 *  1. there is no id parameter: the org id is generated here (UUIDv7); the input schema is strict and rejects `id`;
 *  2. `orgs` is inserted FIRST, so a duplicate id raises 23505 and rolls everything back;
 *  3. the restrictive `first_owner_guard` policy on `memberships` (migration 0010) admits only a first owner of an
 *     org created in this very transaction, for the user set below as `app.user_id`.
 * The two audit events are written in the same transaction (I4): a failure anywhere leaves no org, no membership
 * and no event.
 */
export async function createOrgWithOwner(
  pool: Pool,
  userId: string,
  raw: CreateOrgInput,
  internal: CreateOrgWithOwnerInternal = {},
): Promise<CreateOrgWithOwnerResult> {
  const input = parse(createOrgInput, raw);
  const owner = parse(idSchema, userId);
  const newId = internal.generateId ?? uuidv7;
  const orgId = newId();
  const membershipId = uuidv7();
  const actor = `user:${owner}`;

  return guard(() =>
    withTenantUser(pool, orgId, owner, async (tx) => {
      // The org row's id IS the tenant id (M1 org bootstrap): the transaction set app.org_id = orgId first.
      await tx.insert(orgs).values({ id: orgId, slug: input.slug, name: input.name });
      await tx.insert(memberships).values({
        orgId,
        id: membershipId,
        userId: owner,
        role: 'owner',
        createdBy: actor,
      });
      await audit(tx, {
        orgId,
        actor,
        action: 'org.created',
        targetType: 'org',
        targetId: orgId,
        details: { slug: input.slug },
      });
      await audit(tx, {
        orgId,
        actor,
        action: 'member.added',
        targetType: 'membership',
        targetId: membershipId,
        details: { userId: owner, role: 'owner', via: 'org_creation' },
      });
      return { orgId, membershipId };
    }),
  );
}
