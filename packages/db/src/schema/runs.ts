import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { agentVersions } from './agents.js';
import { createdAt, jsonSizeCheck, tenantPolicy } from './common.js';
import { cases, datasets } from './datasets.js';
import { projects } from './tenancy.js';

export const runs = pgTable(
  'runs',
  {
    orgId: uuid('org_id').notNull(),
    id: uuid('id').notNull(),
    projectId: uuid('project_id').notNull(),
    datasetId: uuid('dataset_id').notNull(),
    agentVersionId: uuid('agent_version_id').notNull(),
    mode: text('mode').notNull(),
    repeats: smallint('repeats').notNull(),
    suiteHash: text('suite_hash').notNull(),
    plannedAttempts: integer('planned_attempts').notNull(),
    engineVersion: text('engine_version').notNull(),
    status: text('status').notNull(),
    trigger: text('trigger').notNull(),
    gitSha: text('git_sha'),
    gitRef: text('git_ref'),
    prNumber: integer('pr_number'),
    createdBy: text('created_by'),
    idempotencyKey: text('idempotency_key'),
    requestHash: text('request_hash'),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    foreignKey({
      columns: [t.orgId, t.projectId],
      foreignColumns: [projects.orgId, projects.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.datasetId],
      foreignColumns: [datasets.orgId, datasets.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.agentVersionId],
      foreignColumns: [agentVersions.orgId, agentVersions.id],
    }).onDelete('restrict'),
    check('runs_mode_check', sql`${t.mode} IN ('live', 'replay')`),
    check('runs_repeats_check', sql`${t.repeats} >= 1`),
    check(
      'runs_status_check',
      sql`${t.status} IN ('queued', 'running', 'completed', 'failed', 'canceled')`,
    ),
    check('runs_trigger_check', sql`${t.trigger} IN ('manual', 'ci', 'schedule')`),
    uniqueIndex('runs_org_idempotency_key_unique')
      .on(t.orgId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    // Q1: keyset-paginated run list.
    index('runs_list_idx').on(t.orgId, t.projectId, t.createdAt.desc(), t.id.desc()),
    // Q2: reusable baseline.
    index('runs_baseline_idx')
      .on(t.orgId, t.projectId, t.agentVersionId, t.suiteHash, t.finishedAt.desc())
      .where(sql`${t.status} = 'completed'`),
    // Q9: runs for a PR.
    index('runs_pr_idx')
      .on(t.orgId, t.projectId, t.prNumber, t.createdAt.desc())
      .where(sql`${t.prNumber} IS NOT NULL`),
    tenantPolicy(),
  ],
).enableRLS();

/** One agent invocation (case x repeat). The rows ARE the run manifest (spec §3.3). */
export const runAttempts = pgTable(
  'run_attempts',
  {
    orgId: uuid('org_id').notNull(),
    id: uuid('id').notNull(),
    runId: uuid('run_id').notNull(),
    caseId: uuid('case_id').notNull(),
    repeatIndex: smallint('repeat_index').notNull(),
    status: text('status').notNull(),
    errorKind: text('error_kind'),
    errorMessage: text('error_message'),
    tries: smallint('tries').notNull().default(0),
    output: jsonb('output'),
    resolvedModel: text('resolved_model'),
    latencyMs: integer('latency_ms'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    foreignKey({
      columns: [t.orgId, t.runId],
      foreignColumns: [runs.orgId, runs.id],
    }).onDelete('restrict'),
    foreignKey({
      columns: [t.orgId, t.caseId],
      foreignColumns: [cases.orgId, cases.id],
    }).onDelete('restrict'),
    unique('run_attempts_org_run_case_repeat_unique').on(t.orgId, t.runId, t.caseId, t.repeatIndex),
    check('run_attempts_repeat_index_check', sql`${t.repeatIndex} >= 0`),
    check(
      'run_attempts_status_check',
      sql`${t.status} IN ('queued', 'running', 'succeeded', 'errored', 'canceled')`,
    ),
    check('run_attempts_error_kind_check', sql`${t.errorKind} IN ('agent', 'infra')`),
    jsonSizeCheck('run_attempts_output_size_check', t.output),
    // Q3 progress counts, Q7 errored attempts.
    index('run_attempts_run_status_idx').on(t.orgId, t.runId, t.status),
    // Q13 history of one case across runs (provisional, spec §5; subject to experiment E1).
    index('run_attempts_case_run_idx').on(t.orgId, t.caseId, t.runId),
    tenantPolicy(),
  ],
).enableRLS();

/** One score per (attempt x deterministic check) through M3; INSERT-only (spec §3.A). */
export const results = pgTable(
  'results',
  {
    orgId: uuid('org_id').notNull(),
    id: uuid('id').notNull(),
    attemptId: uuid('attempt_id').notNull(),
    scorerKind: text('scorer_kind').notNull().default('check'),
    checkName: text('check_name').notNull(),
    status: text('status').notNull(),
    score: doublePrecision('score'),
    passed: boolean('passed'),
    details: jsonb('details'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    foreignKey({
      columns: [t.orgId, t.attemptId],
      foreignColumns: [runAttempts.orgId, runAttempts.id],
    }).onDelete('restrict'),
    check('results_scorer_kind_check', sql`${t.scorerKind} IN ('check')`),
    check('results_status_check', sql`${t.status} IN ('ok', 'error')`),
    check('results_score_range_check', sql`${t.score} BETWEEN 0 AND 1`),
    check('results_status_score_check', sql`(${t.status} = 'ok') = (${t.score} IS NOT NULL)`),
    jsonSizeCheck('results_details_size_check', t.details),
    uniqueIndex('results_org_attempt_check_unique')
      .on(t.orgId, t.attemptId, t.checkName)
      .where(sql`${t.scorerKind} = 'check'`),
    // Full (non-partial) index on the FK columns: the partial unique index above cannot serve
    // queries that do not repeat its predicate. Measured in docs/adr/0013.
    index('results_attempt_idx').on(t.orgId, t.attemptId),
    tenantPolicy(),
  ],
).enableRLS();
