import { z } from 'zod';

/**
 * Enumerations mirrored by `CHECK (col IN (...))` in the database (spec §2.4, D6). The const arrays are the
 * single source for the TypeScript unions and the Zod enums; an integration test compares them with the CHECK
 * constraints actually present in the database, so the three can never drift apart silently.
 */
export const GATE_MODES = ['statistical', 'hard'] as const;
export const RUN_MODES = ['live', 'replay'] as const;
export const RUN_STATUSES = ['queued', 'running', 'completed', 'failed', 'canceled'] as const;
export const RUN_TRIGGERS = ['manual', 'ci', 'schedule'] as const;
export const ATTEMPT_STATUSES = ['queued', 'running', 'succeeded', 'errored', 'canceled'] as const;
export const ERROR_KINDS = ['agent', 'infra'] as const;
export const RESULT_STATUSES = ['ok', 'error'] as const;
export const SCORER_KINDS = ['check'] as const;
export const ON_INCONCLUSIVE = ['neutral', 'block'] as const;
/** Org roles (M2 spec §3.3, §4.3), mirrored by `memberships_role_check`. The permission matrix is M2b-2. */
export const ORG_ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
/**
 * Audit actions (M2 spec §7), mirrored by `audit_events_action_check`. Only actions that some code emits are
 * listed: M2b-1 emits the first two; M2c-1 adds `org.updated`, `project.created` and `project.updated` (migration 0011,
 * ADR 0017); M2c-2 adds `member.role_changed`, `member.removed` and `member.left` (migration 0012).
 */
export const AUDIT_ACTIONS = [
  'org.created',
  'member.added',
  'org.updated',
  'project.created',
  'project.updated',
  'member.role_changed',
  'member.removed',
  'member.left',
] as const;

export type GateMode = (typeof GATE_MODES)[number];
export type RunMode = (typeof RUN_MODES)[number];
export type RunStatus = (typeof RUN_STATUSES)[number];
export type RunTrigger = (typeof RUN_TRIGGERS)[number];
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];
export type ErrorKind = (typeof ERROR_KINDS)[number];
export type ResultStatus = (typeof RESULT_STATUSES)[number];
export type ScorerKind = (typeof SCORER_KINDS)[number];
export type OnInconclusive = (typeof ON_INCONCLUSIVE)[number];
export type OrgRole = (typeof ORG_ROLES)[number];
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const gateModeSchema = z.enum(GATE_MODES);
export const runModeSchema = z.enum(RUN_MODES);
export const runStatusSchema = z.enum(RUN_STATUSES);
export const runTriggerSchema = z.enum(RUN_TRIGGERS);
export const attemptStatusSchema = z.enum(ATTEMPT_STATUSES);
export const errorKindSchema = z.enum(ERROR_KINDS);
export const resultStatusSchema = z.enum(RESULT_STATUSES);
export const scorerKindSchema = z.enum(SCORER_KINDS);
export const onInconclusiveSchema = z.enum(ON_INCONCLUSIVE);
export const orgRoleSchema = z.enum(ORG_ROLES);
export const auditActionSchema = z.enum(AUDIT_ACTIONS);
