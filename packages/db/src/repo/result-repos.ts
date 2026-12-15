import { and, asc, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';

import { results, runAttempts } from '../schema/index.js';
import type { TenantTx } from '../tenant/with-tenant.js';
import { guard, parse } from './helpers.js';
import { idSchema, insertResultInput } from './inputs.js';
import type { ResultRepo, RunAttemptRepo } from './types.js';

/**
 * Read-only on purpose: attempts are created only by createRun (sealed manifest, spec §3.3.4). Status
 * updates arrive with the runner in M3.
 */
export function runAttemptRepo(tx: TenantTx, orgId: string): RunAttemptRepo {
  return {
    listByRun: (runId) =>
      tx
        .select()
        .from(runAttempts)
        .where(and(eq(runAttempts.orgId, orgId), eq(runAttempts.runId, parse(idSchema, runId))))
        .orderBy(asc(runAttempts.caseId), asc(runAttempts.repeatIndex)),
  };
}

export function resultRepo(tx: TenantTx, orgId: string): ResultRepo {
  return {
    insert: (raw) =>
      guard(async () => {
        const input = parse(insertResultInput, raw);
        const [row] = await tx
          .insert(results)
          .values({
            orgId,
            id: uuidv7(),
            attemptId: input.attemptId,
            checkName: input.checkName,
            status: input.status,
            score: input.score ?? null,
            passed: input.passed ?? null,
            details: input.details ?? null,
          })
          .returning();
        if (row === undefined) throw new Error('insert returned no row');
        return row;
      }),
    listByAttempt: (attemptId) =>
      tx
        .select()
        .from(results)
        .where(and(eq(results.orgId, orgId), eq(results.attemptId, parse(idSchema, attemptId))))
        .orderBy(asc(results.checkName)),
  };
}
