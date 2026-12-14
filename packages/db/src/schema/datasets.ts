import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { createdAt, jsonSizeCheck, tenantPolicy } from './common.js';
import { projects } from './tenancy.js';

export const datasets = pgTable(
  'datasets',
  {
    orgId: uuid('org_id').notNull(),
    id: uuid('id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    foreignKey({
      columns: [t.orgId, t.projectId],
      foreignColumns: [projects.orgId, projects.id],
    }).onDelete('restrict'),
    unique('datasets_org_project_name_unique').on(t.orgId, t.projectId, t.name),
    tenantPolicy(),
  ],
).enableRLS();

/** Immutable revisions (privilege-enforced, spec §6): only `retired_at` is updatable by the app role. */
export const cases = pgTable(
  'cases',
  {
    orgId: uuid('org_id').notNull(),
    id: uuid('id').notNull(),
    datasetId: uuid('dataset_id').notNull(),
    key: text('key').notNull(),
    revision: integer('revision').notNull(),
    input: jsonb('input').notNull(),
    expected: jsonb('expected'),
    checks: jsonb('checks')
      .notNull()
      .default(sql`'[]'::jsonb`),
    gateMode: text('gate_mode').notNull().default('statistical'),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    contentHash: text('content_hash').notNull(),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    foreignKey({
      columns: [t.orgId, t.datasetId],
      foreignColumns: [datasets.orgId, datasets.id],
    }).onDelete('restrict'),
    unique('cases_org_dataset_key_revision_unique').on(t.orgId, t.datasetId, t.key, t.revision),
    check('cases_revision_check', sql`${t.revision} >= 1`),
    check('cases_gate_mode_check', sql`${t.gateMode} IN ('statistical', 'hard')`),
    jsonSizeCheck('cases_input_size_check', t.input),
    tenantPolicy(),
  ],
).enableRLS();
