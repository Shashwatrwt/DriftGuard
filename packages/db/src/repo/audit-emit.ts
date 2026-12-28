import { AUDIT_DETAILS } from '@driftguard/core';
import type { AuditAction, AuditDetails } from '@driftguard/core';
import { v7 as uuidv7 } from 'uuid';

import { auditEvents } from '../schema/index.js';
import type { TenantTx } from '../tenant/with-tenant.js';

export interface AuditRow<A extends AuditAction> {
  orgId: string;
  actor: string;
  action: A;
  targetType: string;
  targetId: string;
  details: AuditDetails<A>;
}

/**
 * The one place an `audit_events` row is written (M2 spec §3.3, §7, I4). It runs on the CALLER's transaction, so the
 * event commits or rolls back together with the change it describes. The details are validated by the strict Zod
 * schema of the action first, so a shape that carries an email or a value never reaches the table.
 */
export async function emitAudit<A extends AuditAction>(
  tx: TenantTx,
  row: AuditRow<A>,
): Promise<void> {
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
