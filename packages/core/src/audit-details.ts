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
  // M2c-1. Field NAMES only, never values: an org or project name is content (spec §3.3).
  'org.updated': z.strictObject({
    fields: z
      .array(z.enum(['name']))
      .min(1)
      .max(1),
  }),
  'project.created': z.strictObject({ slug: z.string().min(1).max(64) }),
  'project.updated': z
    .strictObject({
      fields: z
        .array(z.enum(['name', 'gatePolicy', 'archived']))
        .min(1)
        .max(3),
      // The direction of an archive change; present exactly when `fields` contains 'archived'.
      archived: z.boolean().optional(),
    })
    .refine((d) => (d.archived !== undefined) === d.fields.includes('archived'), {
      error: "archived is present exactly when fields contains 'archived'",
    }),
  // M2c-2. Ids and role names only: never an email or a name (spec §3.3).
  'member.role_changed': z
    .strictObject({ userId: z.uuid(), from: orgRoleSchema, to: orgRoleSchema })
    .refine((d) => d.from !== d.to, { error: 'from and to must differ' }),
  'member.removed': z.strictObject({ userId: z.uuid(), role: orgRoleSchema }),
  'member.left': z.strictObject({ userId: z.uuid(), role: orgRoleSchema }),
} as const satisfies Record<AuditAction, z.ZodType>;

export type AuditDetails<A extends AuditAction> = z.output<(typeof AUDIT_DETAILS)[A]>;
