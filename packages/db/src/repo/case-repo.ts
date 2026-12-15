import { caseContentHash } from '@driftguard/core';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';

import { NotFoundError } from '../errors.js';
import { cases, datasets } from '../schema/index.js';
import type { TenantTx } from '../tenant/with-tenant.js';
import { guard, parse } from './helpers.js';
import { createCaseRevisionInput, idSchema } from './inputs.js';
import type { Case, CaseRepo } from './types.js';

/**
 * Q6: the latest revision of every case key in a dataset (`DISTINCT ON (key) ... ORDER BY key, revision DESC`),
 * retired ones included. Callers decide about `retired_at`: a key whose latest revision is retired is gone,
 * it does not fall back to an older revision.
 */
export function latestRevisions(tx: TenantTx, orgId: string, datasetId: string): Promise<Case[]> {
  return tx
    .selectDistinctOn([cases.key])
    .from(cases)
    .where(and(eq(cases.orgId, orgId), eq(cases.datasetId, datasetId)))
    .orderBy(asc(cases.key), desc(cases.revision));
}

export function caseRepo(tx: TenantTx, orgId: string): CaseRepo {
  const get = async (id: string) =>
    (
      await tx
        .select()
        .from(cases)
        .where(and(eq(cases.orgId, orgId), eq(cases.id, parse(idSchema, id))))
        .limit(1)
    )[0] ?? null;
  return {
    createRevision: (raw) =>
      guard(async () => {
        const input = parse(createCaseRevisionInput, raw);
        const [dataset] = await tx
          .select({ id: datasets.id })
          .from(datasets)
          .where(and(eq(datasets.orgId, orgId), eq(datasets.id, input.datasetId)))
          .limit(1);
        if (dataset === undefined) throw new NotFoundError('dataset', input.datasetId);

        const contentHash = caseContentHash({
          input: input.input,
          expected: input.expected ?? null,
          checks: input.checks,
          gateMode: input.gateMode,
          tags: input.tags,
        });
        const [latest] = await tx
          .select()
          .from(cases)
          .where(
            and(
              eq(cases.orgId, orgId),
              eq(cases.datasetId, input.datasetId),
              eq(cases.key, input.key),
            ),
          )
          .orderBy(desc(cases.revision))
          .limit(1);
        // Same content as the live latest revision: no new revision (it would change suite_hash for nothing).
        // A retired latest revision is not reused, so re-creating identical content re-activates the key.
        if (latest?.contentHash === contentHash && latest.retiredAt === null) {
          return { case: latest, created: false };
        }
        const [row] = await tx
          .insert(cases)
          .values({
            orgId,
            id: uuidv7(),
            datasetId: input.datasetId,
            key: input.key,
            revision: (latest?.revision ?? 0) + 1,
            input: input.input,
            expected: input.expected ?? null,
            checks: input.checks,
            gateMode: input.gateMode,
            tags: input.tags,
            contentHash,
          })
          .returning();
        if (row === undefined) throw new Error('insert returned no row');
        return { case: row, created: true };
      }),
    get,
    listLatest: async (datasetId) =>
      (await latestRevisions(tx, orgId, parse(idSchema, datasetId))).filter(
        (c) => c.retiredAt === null,
      ),
    retire: (id) =>
      guard(async () => {
        const caseId = parse(idSchema, id);
        const [row] = await tx
          .update(cases)
          .set({ retiredAt: sql`now()` })
          .where(and(eq(cases.orgId, orgId), eq(cases.id, caseId), isNull(cases.retiredAt)))
          .returning();
        if (row !== undefined) return row;
        const current = await get(caseId); // already retired: idempotent
        if (current === null) throw new NotFoundError('case', caseId);
        return current;
      }),
  };
}
