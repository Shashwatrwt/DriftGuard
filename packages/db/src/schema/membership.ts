import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { createdAt, tenantPolicy } from './common.js';
import { orgs } from './tenancy.js';

/**
 * M2 spec §3.3. Org membership: the single source of truth for who may act in an org (no `owner_id` on orgs).
 *
 * `user_id -> auth_users(id) ON DELETE RESTRICT` is deliberately NOT declared here: it needs an import of
 * `schema/auth.ts`, which only `src/auth-schema.ts` may do (public-api.test.ts). The foreign key is hand-written in
 * migration 0010 and pinned by tenant-meta.test.ts (registered exemption to M1 convention 2, ADR 0016).
 * FORCE RLS, the grants and the restrictive first-owner guard are in migration 0010 as well.
 *
 * The CHECK lists are literals (schema files are loaded by drizzle-kit and do not import workspace packages);
 * repo-enum-checks.test.ts keeps them equal to ORG_ROLES and AUDIT_ACTIONS in core.
 */
export const memberships = pgTable(
  'memberships',
  {
    orgId: uuid('org_id').notNull(),
    id: uuid('id').notNull(),
    userId: uuid('user_id').notNull(),
    role: text('role').notNull(),
    createdAt: createdAt(),
    createdBy: text('created_by').notNull(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedBy: text('removed_by'),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    foreignKey({ columns: [t.orgId], foreignColumns: [orgs.id] }).onDelete('restrict'),
    check('memberships_role_check', sql`${t.role} IN ('owner', 'admin', 'member', 'viewer')`),
    // Serves the per-request membership read; re-adding a removed user inserts a new row.
    uniqueIndex('memberships_org_user_active_unique')
      .on(t.orgId, t.userId)
      .where(sql`${t.removedAt} IS NULL`),
    tenantPolicy(),
  ],
).enableRLS();

/** M2 spec §3.3, §7. INSERT and SELECT only for the app role (no UPDATE at any level). */
export const auditEvents = pgTable(
  'audit_events',
  {
    orgId: uuid('org_id').notNull(),
    id: uuid('id').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    // No foreign key: audit rows must outlive their targets.
    targetId: uuid('target_id'),
    requestId: text('request_id'),
    details: jsonb('details').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    foreignKey({ columns: [t.orgId], foreignColumns: [orgs.id] }).onDelete('restrict'),
    check(
      'audit_events_action_check',
      sql`${t.action} IN ('org.created', 'member.added', 'org.updated', 'project.created', 'project.updated', 'member.role_changed', 'member.removed', 'member.left')`,
    ),
    tenantPolicy(),
  ],
).enableRLS();
