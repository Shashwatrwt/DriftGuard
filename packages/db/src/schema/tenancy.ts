import {
  foreignKey,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { createdAt, tenantPolicy } from './common.js';

/** The tenant root: no org_id column; its policy matches `id` (spec §3.A, §6). */
export const orgs = pgTable(
  'orgs',
  {
    id: uuid('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    createdAt: createdAt(),
  },
  () => [tenantPolicy('id')],
).enableRLS();

export interface GatePolicy {
  schema_version: number;
  on_inconclusive: 'neutral' | 'block';
}

export const projects = pgTable(
  'projects',
  {
    orgId: uuid('org_id').notNull(),
    id: uuid('id').notNull(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    gatePolicy: jsonb('gate_policy').$type<GatePolicy>().notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    foreignKey({ columns: [t.orgId], foreignColumns: [orgs.id] }).onDelete('restrict'),
    unique('projects_org_slug_unique').on(t.orgId, t.slug),
    tenantPolicy(),
  ],
).enableRLS();
