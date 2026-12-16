import { attemptStatusSchema, errorKindSchema } from '@driftguard/core';
import type { AttemptStatus } from '@driftguard/core';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';

import { results, runAttempts } from '../schema/index.js';
import type { TenantTx } from '../tenant/with-tenant.js';
import { guard, parse } from './helpers.js';
import { historyOptions, idSchema, insertResultInput } from './inputs.js';
import type { AttemptProgress, ResultRepo, RunAttemptRepo } from './types.js';

/** Q13: the default page. The query is provisional (spec §5, M6), so the cap stays modest. */
const DEFAULT_HISTORY = 100;

/**
 * Read-only on purpose: attempts are created only by createRun (sealed manifest, spec §3.3.4). Status
 * updates arrive with the runner in M3.
 */
export function runAttemptRepo(tx: TenantTx, orgId: string): RunAttemptRepo {
  return {
    // Q3
    progress: async (runId) => {
      const rows = await tx
        .select({ status: runAttempts.status, n: sql<number>`count(*)::int` })
        .from(runAttempts)
        .where(and(eq(runAttempts.orgId, orgId), eq(runAttempts.runId, parse(idSchema, runId))))
        .groupBy(runAttempts.status);
      const progress: AttemptProgress = {
        queued: 0,
        running: 0,
        succeeded: 0,
        errored: 0,
        canceled: 0,
        total: 0,
      };
      for (const row of rows) {
        progress[attemptStatusSchema.parse(row.status)] = row.n;
        progress.total += row.n;
      }
      return progress;
    },

    // Q7: without `output` (untrusted and possibly large); the case and repeat identify the attempt.
    listErrored: async (runId) => {
      const rows = await tx
        .select({
          id: runAttempts.id,
          caseId: runAttempts.caseId,
          repeatIndex: runAttempts.repeatIndex,
          errorKind: runAttempts.errorKind,
          errorMessage: runAttempts.errorMessage,
          tries: runAttempts.tries,
          finishedAt: runAttempts.finishedAt,
        })
        .from(runAttempts)
        .where(
          and(
            eq(runAttempts.orgId, orgId),
            eq(runAttempts.runId, parse(idSchema, runId)),
            eq(runAttempts.status, 'errored'),
          ),
        )
        .orderBy(asc(runAttempts.caseId), asc(runAttempts.repeatIndex));
      return rows.map((r) => ({
        ...r,
        errorKind: r.errorKind === null ? null : errorKindSchema.parse(r.errorKind),
      }));
    },

    // Q13: provisional (spec §5). `created_at DESC, id DESC` is total, so repeated reads agree.
    historyForCase: async (caseId, rawOptions = {}) => {
      const options = parse(historyOptions, rawOptions);
      const rows = await tx
        .select({
          id: runAttempts.id,
          runId: runAttempts.runId,
          caseId: runAttempts.caseId,
          repeatIndex: runAttempts.repeatIndex,
          status: runAttempts.status,
          errorKind: runAttempts.errorKind,
          latencyMs: runAttempts.latencyMs,
          costUsd: runAttempts.costUsd,
          createdAt: runAttempts.createdAt,
          finishedAt: runAttempts.finishedAt,
        })
        .from(runAttempts)
        .where(and(eq(runAttempts.orgId, orgId), eq(runAttempts.caseId, parse(idSchema, caseId))))
        .orderBy(desc(runAttempts.createdAt), desc(runAttempts.id))
        .limit(options.limit ?? DEFAULT_HISTORY);
      return rows.map((r) => ({
        ...r,
        status: attemptStatusSchema.parse(r.status) satisfies AttemptStatus,
        errorKind: r.errorKind === null ? null : errorKindSchema.parse(r.errorKind),
      }));
    },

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
