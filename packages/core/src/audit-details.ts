import { z } from 'zod';

import { orgRoleSchema } from './enums.js';
import type { AuditAction } from './enums.js';

/**
 * `audit_events.details` per action (M2 spec §3.3, §7): ids, role names and the slug only, never emails or
 * content. Strict objects, so a stray key (an email, a name) is rejected before it can reach the database.
 * `satisfies Record<AuditAction, ...>`: a new action does not compile until it has a details schema.
 */
export const AUDIT_DETAILS = {
  'org.created': z.strictObject({ slug: z.string().min(1).max(64) }),
  'member.added': z.strictObject({
    userId: z.uuid(),
    role: orgRoleSchema,
    // M6 adds 'invitation'.
    via: z.enum(['org_creation']),
  }),
} as const satisfies Record<AuditAction, z.ZodType>;

export type AuditDetails<A extends AuditAction> = z.output<(typeof AUDIT_DETAILS)[A]>;
