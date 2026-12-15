import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import type { Database } from '../../src/index.js';
import { withTenant } from '../../src/tenant/with-tenant.js';
import type { TenantTx } from '../../src/tenant/with-tenant.js';
import { newId } from './seed.js';

export interface RepoSeed {
  orgId: string;
  projectId: string;
  datasetId: string;
  agentId: string;
  agentVersionId: string;
  caseIds: string[];
  runId: string;
  attemptId: string;
  resultId: string;
}

export const RUN_KEY = 'same-key';

/**
 * Seeds one org through the PUBLIC repositories (so it also exercises them). Names, slugs and the idempotency
 * key are identical across labels on purpose: a cross-tenant leak would then show up as a wrong-org row,
 * not as a harmless "not found".
 */
export async function seedViaRepos(
  database: Database,
  label: string,
  options: { cases?: number; repeats?: number } = {},
): Promise<RepoSeed> {
  const orgId = newId();
  const nCases = options.cases ?? 2;
  return database.withTenant(orgId, async (r) => {
    await r.orgs.create({ slug: `org-${label}`, name: `Org ${label}` });
    const project = await r.projects.create({ slug: 'proj', name: 'Project' });
    const dataset = await r.datasets.create({ projectId: project.id, name: 'dataset' });
    const caseIds: string[] = [];
    for (let i = 0; i < nCases; i++) {
      const { case: c } = await r.cases.createRevision({
        datasetId: dataset.id,
        key: `case-${String(i)}`,
        input: { q: `question ${String(i)}` },
        checks: [{ name: 'exact_match', kind: 'exact_match' }],
      });
      caseIds.push(c.id);
    }
    const agent = await r.agents.create({ projectId: project.id, name: 'agent' });
    const { version } = await r.agentVersions.getOrCreate({
      agentId: agent.id,
      config: { prompt: 'be helpful', model: 'model-1' },
    });
    const { run } = await r.runs.createRun({
      projectId: project.id,
      datasetId: dataset.id,
      agentVersionId: version.id,
      mode: 'live',
      repeats: options.repeats ?? 1,
      trigger: 'manual',
      engineVersion: 'engine-test-1',
      idempotencyKey: RUN_KEY,
    });
    const attempts = await r.runAttempts.listByRun(run.id);
    const attemptId = attempts[0]?.id;
    if (attemptId === undefined) throw new Error('seed: run has no attempts');
    const result = await r.results.insert({
      attemptId,
      checkName: 'exact_match',
      status: 'ok',
      score: 1,
      passed: true,
    });
    return {
      orgId,
      projectId: project.id,
      datasetId: dataset.id,
      agentId: agent.id,
      agentVersionId: version.id,
      caseIds,
      runId: run.id,
      attemptId,
      resultId: result.id,
    };
  });
}

/** Raw SQL as the app role inside a tenant transaction (tests may; apps may not). */
export function rawTenantTx<T>(
  pool: Pool,
  orgId: string,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  return withTenant(pool, orgId, fn);
}

export async function countRows(pool: Pool, orgId: string, table: string): Promise<number> {
  return rawTenantTx(pool, orgId, async (tx) => {
    const res = await tx.execute<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM ${sql.identifier(table)}`,
    );
    return Number(res.rows[0]?.n);
  });
}
