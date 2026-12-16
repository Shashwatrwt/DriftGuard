import { and, asc, eq, sql } from 'drizzle-orm';

import { cases, results, runAttempts } from '../schema/index.js';
import type { TenantTx } from '../tenant/with-tenant.js';
import { parse } from './helpers.js';
import { checkNameSchema, idSchema, scoreOptions } from './inputs.js';
import type { HardGateFinding, PairedCaseScore, ScoreRepo } from './types.js';

/**
 * The statistics-facing read model (spec §1, ADR 0011). It returns ONE number per case: the mean of that case's
 * ok scores over its repeats, with the count of repeats it averages. Repeats are nested inside a case, so
 * the case, not the attempt, is the unit of analysis; no attempt-level value leaves this module.
 *
 * Errored attempts have no ok score, so they are absent from Q4 and Q5 ("informative missingness": a
 * regression that increases errors is invisible here). Q3/Q7 report them; Q5 must never be the only input
 * to a verdict.
 */
export function scoreRepo(tx: TenantTx, orgId: string): ScoreRepo {
  /**
   * Q4 / Q4t as a subquery, so Q5 can join two of them. Statistical cases only (hard cases are gated by
   * Q14), ok results only, grouped by the pinned case revision id.
   */
  const q4 = (alias: string, runId: string, checkName: string, tag: string | undefined) =>
    tx
      .select({
        caseId: cases.id,
        // Aliases are per subquery: Drizzle references a subquery's computed columns unqualified, so two
        // subqueries joined in Q5 must not share a name.
        mean: sql<number>`avg(${results.score})`.as(`${alias}_mean`),
        nRepeats: sql<number>`count(*)::int`.as(`${alias}_n_repeats`),
      })
      .from(results)
      .innerJoin(
        runAttempts,
        and(eq(runAttempts.orgId, results.orgId), eq(runAttempts.id, results.attemptId)),
      )
      .innerJoin(cases, and(eq(cases.orgId, runAttempts.orgId), eq(cases.id, runAttempts.caseId)))
      .where(
        and(
          eq(results.orgId, orgId),
          eq(runAttempts.runId, runId),
          eq(results.checkName, checkName),
          eq(results.status, 'ok'),
          eq(cases.gateMode, 'statistical'),
          tag === undefined ? undefined : sql`${cases.tags} @> ARRAY[${tag}]::text[]`,
        ),
      )
      .groupBy(cases.id)
      .as(alias);

  return {
    // Q4, Q4t
    perCase: async (runId, checkName, rawOptions = {}) => {
      const { tag } = parse(scoreOptions, rawOptions);
      const q = q4('q', parse(idSchema, runId), parse(checkNameSchema, checkName), tag);
      return tx
        .select({ caseId: q.caseId, mean: q.mean, nRepeats: q.nRepeats })
        .from(q)
        .orderBy(asc(q.caseId));
    },

    // Q5: FULL OUTER JOIN of two Q4 aggregates on case id; a missing side means "no ok score in that run".
    paired: async (baselineRunId, candidateRunId, checkName, rawOptions = {}) => {
      const { tag } = parse(scoreOptions, rawOptions);
      const check = parse(checkNameSchema, checkName);
      const b = q4('b', parse(idSchema, baselineRunId), check, tag);
      const c = q4('c', parse(idSchema, candidateRunId), check, tag);
      const caseId = sql<string>`coalesce(${b.caseId}, ${c.caseId})`;
      const rows = await tx
        .select({
          caseId,
          // The FULL JOIN makes every column of the missing side NULL; Drizzle does not widen the type of
          // computed subquery columns, so say so here.
          bMean: sql<number | null>`${b.mean}`,
          bN: sql<number | null>`${b.nRepeats}`,
          cMean: sql<number | null>`${c.mean}`,
          cN: sql<number | null>`${c.nRepeats}`,
        })
        .from(b)
        .fullJoin(c, eq(b.caseId, c.caseId))
        .orderBy(asc(caseId));
      const items: PairedCaseScore[] = rows.map((r) => ({
        caseId: r.caseId,
        baseline: r.bMean === null || r.bN === null ? null : { mean: r.bMean, nRepeats: r.bN },
        candidate: r.cMean === null || r.cN === null ? null : { mean: r.cMean, nRepeats: r.cN },
      }));
      const nPaired = items.filter((i) => i.baseline !== null && i.candidate !== null).length;
      return {
        items,
        nPaired,
        nBaselineOnly: items.filter((i) => i.candidate === null).length,
        nCandidateOnly: items.filter((i) => i.baseline === null).length,
      };
    },

    // Q14: hard cases only (whatever their tags). An errored attempt is reported once, as `attempt_errored`;
    // the error results such an attempt may carry are consequences, not separate findings.
    hardGateFindings: async (runId) => {
      const id = parse(idSchema, runId);
      const hard = and(
        eq(runAttempts.orgId, orgId),
        eq(runAttempts.runId, id),
        eq(cases.gateMode, 'hard'),
      );
      const erroredAttempts = await tx
        .select({
          caseId: cases.id,
          caseKey: cases.key,
          attemptId: runAttempts.id,
          repeatIndex: runAttempts.repeatIndex,
        })
        .from(runAttempts)
        .innerJoin(cases, and(eq(cases.orgId, runAttempts.orgId), eq(cases.id, runAttempts.caseId)))
        .where(and(hard, eq(runAttempts.status, 'errored')));
      const badChecks = await tx
        .select({
          caseId: cases.id,
          caseKey: cases.key,
          attemptId: runAttempts.id,
          repeatIndex: runAttempts.repeatIndex,
          checkName: results.checkName,
          status: results.status,
        })
        .from(results)
        .innerJoin(
          runAttempts,
          and(eq(runAttempts.orgId, results.orgId), eq(runAttempts.id, results.attemptId)),
        )
        .innerJoin(cases, and(eq(cases.orgId, runAttempts.orgId), eq(cases.id, runAttempts.caseId)))
        .where(
          and(
            hard,
            sql`${runAttempts.status} <> 'errored'`,
            sql`(${results.status} = 'error' OR ${results.passed} = false)`,
          ),
        );
      const findings: HardGateFinding[] = [
        ...erroredAttempts.map((a): HardGateFinding => ({
          ...a,
          checkName: null,
          reason: 'attempt_errored',
        })),
        ...badChecks.map(({ status, ...rest }): HardGateFinding => ({
          ...rest,
          reason: status === 'error' ? 'check_error' : 'check_failed',
        })),
      ];
      // Case id (UUIDv7: creation order), repeat, then the check name; code-unit order on lowercase hex ids
      // matches Postgres' uuid order.
      return findings.sort(
        (x, y) =>
          compare(x.caseId, y.caseId) ||
          x.repeatIndex - y.repeatIndex ||
          compare(x.checkName ?? '', y.checkName ?? ''),
      );
    },
  };
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
