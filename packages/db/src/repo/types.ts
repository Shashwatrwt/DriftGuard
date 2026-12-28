import type {
  AgentConfig,
  AttemptStatus,
  CaseCheck,
  ErrorKind,
  GateMode,
  GatePolicy,
  JsonValue,
  OnInconclusive,
  OrgRole,
  ResultStatus,
  RunMode,
  RunStatus,
  RunTrigger,
} from '@driftguard/core';

import type * as schema from '../schema/index.js';

/** Plain row DTOs. Types only: nothing here carries a connection or a query builder. */
export type Org = typeof schema.orgs.$inferSelect;
export type Project = typeof schema.projects.$inferSelect;
export type Dataset = typeof schema.datasets.$inferSelect;
export type Case = typeof schema.cases.$inferSelect;
export type Agent = typeof schema.agents.$inferSelect;
export type AgentVersion = typeof schema.agentVersions.$inferSelect;
export type Run = typeof schema.runs.$inferSelect;
export type RunAttempt = typeof schema.runAttempts.$inferSelect;
export type Result = typeof schema.results.$inferSelect;

export interface Page<T> {
  items: T[];
  /** Opaque; pass back as `cursor` for the next page, null at the end. */
  nextCursor: string | null;
}

export interface CreateOrgInput {
  slug: string;
  name: string;
}

export interface GatePolicyInput {
  schema_version?: GatePolicy['schema_version'] | undefined;
  on_inconclusive?: OnInconclusive | undefined;
}
export interface CreateProjectInput {
  slug: string;
  name: string;
  gatePolicy?: GatePolicyInput | undefined;
}
export interface UpdateProjectInput {
  name?: string | undefined;
  gatePolicy?: GatePolicyInput | undefined;
  archivedAt?: Date | null | undefined;
}

export interface CreateDatasetInput {
  projectId: string;
  name: string;
  description?: string | null | undefined;
}
export interface UpdateDatasetInput {
  name?: string | undefined;
  description?: string | null | undefined;
  archivedAt?: Date | null | undefined;
}

export interface CreateAgentInput {
  projectId: string;
  name: string;
  description?: string | null | undefined;
}
export interface UpdateAgentInput {
  name?: string | undefined;
  description?: string | null | undefined;
}

export type CaseCheckInput = Pick<CaseCheck, 'name' | 'kind'> & Partial<Pick<CaseCheck, 'params'>>;
export interface CreateCaseRevisionInput {
  datasetId: string;
  key: string;
  input: JsonValue;
  expected?: JsonValue | null | undefined;
  checks?: CaseCheckInput[] | undefined;
  gateMode?: GateMode | undefined;
  tags?: string[] | undefined;
}

export type AgentConfigInput = Pick<AgentConfig, 'prompt' | 'model'> &
  Partial<Pick<AgentConfig, 'params' | 'tools'>>;
export interface GetOrCreateAgentVersionInput {
  agentId: string;
  config: AgentConfigInput;
  gitSha?: string | null | undefined;
}

export interface CreateRunInput {
  projectId: string;
  datasetId: string;
  agentVersionId: string;
  mode: RunMode;
  repeats: number;
  trigger: RunTrigger;
  /** Platform/check-engine version that will score the run (spec §3.3.5). */
  engineVersion: string;
  /** Explicit case ids. Omitted: the latest non-retired revision of every case key in the dataset (Q6). */
  caseIds?: string[] | undefined;
  gitSha?: string | null | undefined;
  gitRef?: string | null | undefined;
  prNumber?: number | null | undefined;
  createdBy?: string | null | undefined;
  idempotencyKey?: string | null | undefined;
}

export interface InsertResultInput {
  attemptId: string;
  checkName: string;
  status: ResultStatus;
  score?: number | null | undefined;
  passed?: boolean | null | undefined;
  details?: JsonValue | null | undefined;
}

export interface FindBaselineInput {
  projectId: string;
  agentVersionId: string;
  suiteHash: string;
  mode: RunMode;
  /** A baseline must have at least this many repeats. */
  minRepeats: number;
}

export interface LimitOption {
  limit?: number | undefined;
}

/** Q3: attempts of one run by status. All five statuses are always present. */
export type AttemptProgress = Record<AttemptStatus, number> & { total: number };

/** Q7: an errored attempt, without its (untrusted, possibly large) output. */
export interface ErroredAttempt {
  id: string;
  caseId: string;
  repeatIndex: number;
  errorKind: ErrorKind | null;
  errorMessage: string | null;
  tries: number;
  finishedAt: Date | null;
}

/** Q13: one attempt of a case in some run, without its output. */
export interface AttemptHistoryItem {
  id: string;
  runId: string;
  caseId: string;
  repeatIndex: number;
  status: AttemptStatus;
  errorKind: ErrorKind | null;
  latencyMs: number | null;
  costUsd: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

/**
 * The ONLY score shape the stats layer sees (spec §1): one row per case, the mean over its repeats and how
 * many repeats it is the mean of. No attempt-level value is reachable from here.
 */
export interface CaseScore {
  caseId: string;
  mean: number;
  nRepeats: number;
}
export interface ScoreSide {
  mean: number;
  nRepeats: number;
}
/** Q5: one case; `null` on a side means that run has no ok score for it (unpaired). */
export interface PairedCaseScore {
  caseId: string;
  baseline: ScoreSide | null;
  candidate: ScoreSide | null;
}
export interface PairedScores {
  items: PairedCaseScore[];
  nPaired: number;
  nBaselineOnly: number;
  nCandidateOnly: number;
}
export interface ScoreOptions {
  /** Q4t / Q5 restricted to cases carrying this tag. */
  tag?: string | undefined;
}

/** Q14: why a hard-gate case counts against a run. */
export type HardGateReason = 'attempt_errored' | 'check_failed' | 'check_error';
export interface HardGateFinding {
  caseId: string;
  caseKey: string;
  attemptId: string;
  repeatIndex: number;
  /** null for `attempt_errored` (the attempt produced no check result). */
  checkName: string | null;
  reason: HardGateReason;
}

/** RP7: what the verdict logic (M5) needs to know before it compares two runs. */
export interface RunCompatibility {
  sameDataset: boolean;
  /** Equal `suite_hash`: same case revisions with the same content, i.e. fully paired (spec §3.3.6). */
  sameSuite: boolean;
  engineVersionMatch: boolean;
  baselineEngineVersion: string;
  candidateEngineVersion: string;
}

export interface TransitionOptions {
  /** Failure or cancellation reason; only with `failed` or `canceled`. */
  error?: string | undefined;
}

export interface ListRunsOptions {
  limit?: number | undefined;
  cursor?: string | undefined;
}

export interface OrgRepo {
  /** Creates the tenant's own org row (id = the tenant id). The only way an org comes into being (spec §6). */
  create(input: CreateOrgInput): Promise<Org>;
  get(): Promise<Org | null>;
}
export interface ProjectRepo {
  create(input: CreateProjectInput): Promise<Project>;
  get(id: string): Promise<Project | null>;
  getBySlug(slug: string): Promise<Project | null>;
  list(options?: { includeArchived?: boolean }): Promise<Project[]>;
  update(id: string, patch: UpdateProjectInput): Promise<Project>;
}
export interface DatasetRepo {
  create(input: CreateDatasetInput): Promise<Dataset>;
  get(id: string): Promise<Dataset | null>;
  list(projectId: string): Promise<Dataset[]>;
  update(id: string, patch: UpdateDatasetInput): Promise<Dataset>;
}
export interface CaseRepo {
  /** New revision, or the existing latest revision when the content hash is unchanged. */
  createRevision(input: CreateCaseRevisionInput): Promise<{ case: Case; created: boolean }>;
  get(id: string): Promise<Case | null>;
  /** Q6: latest revision of each key, retired keys excluded. */
  listLatest(datasetId: string): Promise<Case[]>;
  retire(id: string): Promise<Case>;
}
export interface AgentRepo {
  create(input: CreateAgentInput): Promise<Agent>;
  get(id: string): Promise<Agent | null>;
  list(projectId: string): Promise<Agent[]>;
  update(id: string, patch: UpdateAgentInput): Promise<Agent>;
}
export interface AgentVersionRepo {
  /** Same config (by hash) returns the existing version. */
  getOrCreate(
    input: GetOrCreateAgentVersionInput,
  ): Promise<{ version: AgentVersion; created: boolean }>;
  get(id: string): Promise<AgentVersion | null>;
  list(agentId: string): Promise<AgentVersion[]>;
}
export interface RunRepo {
  /** Atomic manifest (spec §3.3): either the run and every attempt exist, or nothing does. */
  createRun(input: CreateRunInput): Promise<{ run: Run; created: boolean }>;
  get(id: string): Promise<Run | null>;
  /** Q1: newest first, keyset-paginated. */
  list(projectId: string, options?: ListRunsOptions): Promise<Page<Run>>;
  /** Q2: newest completed run (by finished_at) that can serve as a cached baseline, or null. */
  findReusableBaseline(input: FindBaselineInput): Promise<Run | null>;
  /** Q9: runs for a pull request, `created_at DESC, id DESC`. */
  listForPr(projectId: string, prNumber: number, options?: LimitOption): Promise<Run[]>;
  /** RP7: compatibility of two runs. Throws NotFoundError if either is missing. */
  checkCompatibility(baselineRunId: string, candidateRunId: string): Promise<RunCompatibility>;
  /**
   * Compare-and-set status change (spec §3.3.4). Throws NotFoundError, IllegalTransitionError (not allowed
   * from the current status, including same-state) or ManifestInvariantError.
   */
  transition(runId: string, to: RunStatus, options?: TransitionOptions): Promise<Run>;
}
export interface RunAttemptRepo {
  listByRun(runId: string): Promise<RunAttempt[]>;
  /** Q3. */
  progress(runId: string): Promise<AttemptProgress>;
  /** Q7. */
  listErrored(runId: string): Promise<ErroredAttempt[]>;
  /** Q13: newest first (`created_at DESC, id DESC`). Provisional (M6). */
  historyForCase(caseId: string, options?: LimitOption): Promise<AttemptHistoryItem[]>;
}
export interface ScoreRepo {
  /** Q4 (and Q4t with `tag`): per-case scores of one run and check; statistical cases, ok results only. */
  perCase(runId: string, checkName: string, options?: ScoreOptions): Promise<CaseScore[]>;
  /** Q5: baseline vs candidate per case (FULL OUTER JOIN on case id). */
  paired(
    baselineRunId: string,
    candidateRunId: string,
    checkName: string,
    options?: ScoreOptions,
  ): Promise<PairedScores>;
  /** Q14: hard-gate cases of one run that errored or failed a check. Not a statistics input. */
  hardGateFindings(runId: string): Promise<HardGateFinding[]>;
}
export interface ResultRepo {
  insert(input: InsertResultInput): Promise<Result>;
  listByAttempt(attemptId: string): Promise<Result[]>;
}

/**
 * What `withMember` tells its callback about the verified caller (M2 spec §4.1 step 4). Read-only facts: nothing here
 * writes a membership (that is `MemberRepos.members`, which re-reads the caller under the org lock).
 */
export interface MemberContext {
  /** The caller's role as read from `memberships` in THIS transaction (I1). */
  readonly role: OrgRole;
  /** `user:<uuid>`, the actor string for audit rows and `created_by`. */
  readonly actor: string;
  readonly userId: string;
}

/** What a `withTenant` callback receives. No raw client, transaction or schema is reachable from here. */
export interface TenantRepos {
  orgs: OrgRepo;
  projects: ProjectRepo;
  datasets: DatasetRepo;
  cases: CaseRepo;
  agents: AgentRepo;
  agentVersions: AgentVersionRepo;
  runs: RunRepo;
  runAttempts: RunAttemptRepo;
  results: ResultRepo;
  scores: ScoreRepo;
}

export interface UpdateOrgInput {
  name: string;
}
/** `orgs.update` exists only on the `withMember` door: it writes `org.updated` in the same transaction (I4, ADR 0017). */
export interface MemberOrgRepo extends OrgRepo {
  update(patch: UpdateOrgInput): Promise<Org>;
}

/**
 * What a `withMember` callback receives (M2 spec §4.1 step 4, I4; ADR 0017 item 32). The same repositories as
 * `TenantRepos`, except that the org-scoped WRITES are audited: `orgs.update`, `projects.create` and `projects.update`
 * write their `audit_events` row inside the method, in the caller's transaction, with the verified actor. The same
 * method names on a `withTenant` repository (workers, M1 fixtures) write no audit row. A test lists every write method
 * and requires an audit action for each.
 */
export interface MemberRepos extends Omit<TenantRepos, 'orgs'> {
  orgs: MemberOrgRepo;
  /** Membership management (M2c-2). Exists only on the `withMember` door; `withTenant` repositories have no `members`. */
  members: MemberRepo;
}

/** One row of the member list. `email` is null unless the caller's role is in `EMAIL_VISIBLE_ROLES`. */
export interface MemberListItem {
  userId: string;
  name: string;
  email: string | null;
  role: OrgRole;
  joinedAt: Date;
}
/** The membership a change was applied to: ids and role only. */
export interface MemberChange {
  userId: string;
  role: OrgRole;
}
export interface ChangeRoleInput {
  userId: string;
  role: OrgRole;
  /** When the CALLER's session was created. An HTTP fact the repository cannot verify; it only compares (R4). */
  sessionCreatedAt: Date;
}
export interface RemoveMemberInput {
  userId: string;
  sessionCreatedAt: Date;
}

/**
 * Membership management (M2 spec §4.3-4.6, ADR 0017). Every mutation takes the per-org lock first, re-reads the actor
 * and the target under it, applies the target rules, writes with a compare-and-set, recounts the active owners (none
 * left: `LastOwnerError`, rolled back) and writes its audit event in the same transaction.
 */
export interface MemberRepo {
  /** Active members of this org, oldest first. A viewer or member gets no `email` (the statement does not select it). */
  list(): Promise<MemberListItem[]>;
  /** Changing a member to the role they already have writes nothing and returns `changed: false`. */
  changeRole(input: ChangeRoleInput): Promise<{ member: MemberChange; changed: boolean }>;
  remove(input: RemoveMemberInput): Promise<{ member: MemberChange }>;
  /** The caller leaves the org. Allowed for every role; only the last-owner rule applies. */
  leave(): Promise<{ member: MemberChange }>;
}
