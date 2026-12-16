import type { TenantTx } from '../tenant/with-tenant.js';
import { agentRepo, agentVersionRepo, datasetRepo } from './catalog-repos.js';
import { caseRepo } from './case-repo.js';
import { resultRepo, runAttemptRepo } from './result-repos.js';
import { runRepo } from './run-repo.js';
import { scoreRepo } from './score-repo.js';
import { orgRepo, projectRepo } from './tenancy-repos.js';
import type { TenantRepos } from './types.js';

/**
 * The only place a transaction meets the repositories. Each repository closes over `tx` and `orgId`; what
 * leaves this function (and so what an app's `withTenant` callback receives) is plain methods returning
 * plain data. No raw client, transaction or schema is reachable from the result.
 */
export function buildRepos(tx: TenantTx, orgId: string): TenantRepos {
  return {
    orgs: orgRepo(tx, orgId),
    projects: projectRepo(tx, orgId),
    datasets: datasetRepo(tx, orgId),
    cases: caseRepo(tx, orgId),
    agents: agentRepo(tx, orgId),
    agentVersions: agentVersionRepo(tx, orgId),
    runs: runRepo(tx, orgId),
    runAttempts: runAttemptRepo(tx, orgId),
    results: resultRepo(tx, orgId),
    scores: scoreRepo(tx, orgId),
  };
}
