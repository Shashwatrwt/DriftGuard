import type {
  AgentConfig,
  CaseCheck,
  GateMode,
  GatePolicy,
  JsonValue,
  OnInconclusive,
  ResultStatus,
  RunMode,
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
}
export interface RunAttemptRepo {
  listByRun(runId: string): Promise<RunAttempt[]>;
}
export interface ResultRepo {
  insert(input: InsertResultInput): Promise<Result>;
  listByAttempt(attemptId: string): Promise<Result[]>;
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
}
