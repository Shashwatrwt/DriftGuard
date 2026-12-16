import { createHash } from 'node:crypto';

import type pg from 'pg';

import { newId } from './seed.js';

export interface RawRunSpec {
  orgId: string;
  projectId: string;
  datasetId: string;
  agentVersionId: string;
  caseIds: string[];
  repeats: number;
  engineVersion?: string;
}

/**
 * Tamper simulation (spec §8.2 named owner-role exception): writes a run and its manifest with raw SQL as the
 * OWNER role, bypassing the repository's same-project checks. Hashes and counts are computed independently
 * (plain crypto, not @driftguard/core) so the row violates exactly the rule the caller breaks on purpose.
 */
export async function insertRawRun(
  owner: pg.Pool,
  spec: RawRunSpec,
): Promise<{ runId: string; attemptIds: string[] }> {
  const { rows } = await owner.query<{ id: string; content_hash: string }>(
    'SELECT id, content_hash FROM cases WHERE org_id = $1 AND id = ANY($2::uuid[]) ORDER BY id',
    [spec.orgId, spec.caseIds],
  );
  const pairs = rows.map((r) => [r.id, r.content_hash]);
  const suiteHash = createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
  const runId = newId();
  await owner.query(
    `INSERT INTO runs (org_id, id, project_id, dataset_id, agent_version_id, mode, repeats, suite_hash,
       planned_attempts, engine_version, status, "trigger")
     VALUES ($1,$2,$3,$4,$5,'live',$6,$7,$8,$9,'queued','manual')`,
    [
      spec.orgId,
      runId,
      spec.projectId,
      spec.datasetId,
      spec.agentVersionId,
      spec.repeats,
      suiteHash,
      spec.caseIds.length * spec.repeats,
      spec.engineVersion ?? 'engine-tamper',
    ],
  );
  const attemptIds: string[] = [];
  for (const caseId of spec.caseIds) {
    for (let repeat = 0; repeat < spec.repeats; repeat++) {
      const id = newId();
      attemptIds.push(id);
      await owner.query(
        `INSERT INTO run_attempts (org_id, id, run_id, case_id, repeat_index, status)
         VALUES ($1,$2,$3,$4,$5,'queued')`,
        [spec.orgId, id, runId, caseId, repeat],
      );
    }
  }
  return { runId, attemptIds };
}
