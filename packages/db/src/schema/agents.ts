import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { createdAt, tenantPolicy } from './common.js';
import { projects } from './tenancy.js';

export const agents = pgTable(
  'agents',
  {
    orgId: uuid('org_id').notNull(),
    id: uuid('id').notNull(),
    projectId: uuid('project_id').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    foreignKey({
      columns: [t.orgId, t.projectId],
      foreignColumns: [projects.orgId, projects.id],
    }).onDelete('restrict'),
    unique('agents_org_project_name_unique').on(t.orgId, t.projectId, t.name),
    tenantPolicy(),
  ],
).enableRLS();

/** Immutable: the app role has no UPDATE privilege at all (spec §6). */
export const agentVersions = pgTable(
  'agent_versions',
  {
    orgId: uuid('org_id').notNull(),
    id: uuid('id').notNull(),
    agentId: uuid('agent_id').notNull(),
    version: integer('version').notNull(),
    config: jsonb('config').notNull(),
    configHash: text('config_hash').notNull(),
    gitSha: text('git_sha'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    foreignKey({
      columns: [t.orgId, t.agentId],
      foreignColumns: [agents.orgId, agents.id],
    }).onDelete('restrict'),
    unique('agent_versions_org_agent_version_unique').on(t.orgId, t.agentId, t.version),
    unique('agent_versions_org_agent_config_hash_unique').on(t.orgId, t.agentId, t.configHash),
    check('agent_versions_version_check', sql`${t.version} >= 1`),
    tenantPolicy(),
  ],
).enableRLS();
