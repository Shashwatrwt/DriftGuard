import { suiteHash } from '@driftguard/core';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';

import {
  IdempotencyConflictError,
  NotFoundError,
  ProjectMismatchError,
  ValidationError,
} from '../errors.js';
import { attemptChunkRows } from '../limits.js';
import {
  agents,
  agentVersions,
  cases,
  datasets,
  projects,
  runAttempts,
  runs,
} from '../schema/index.js';
import type { TenantTx } from '../tenant/with-tenant.js';
import { latestRevisions } from './case-repo.js';
import { createRunInputSchema, createRunRequestHash, plannedAttempts } from './create-run-input.js';
import { guard, parse } from './helpers.js';
import { idSchema, listRunsOptions } from './inputs.js';
import type { Case, Run, RunRepo } from './types.js';

const DEFAULT_PAGE = 50;
/** Ids per `IN (...)` lookup: far below the bind-parameter limit. */
const LOOKUP_CHUNK = 10_000;

/**
 * Keyset cursor for Q1. `created_at` is carried as Postgres' own text form: a JS Date has millisecond
 * precision and would skip or repeat rows that differ by microseconds.
 */
const cursorSchema = z.tuple([z.string().min(1).max(64), idSchema]);
const encodeCursor = (createdAtText: string, id: string): string =>
  Buffer.from(JSON.stringify([createdAtText, id])).toString('base64url');
function decodeCursor(cursor: string): [string, string] {
  try {
    return parse(cursorSchema, JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw new ValidationError('invalid input: cursor is not a cursor returned by this API');
  }
}

async function findByIdempotencyKey(
  tx: TenantTx,
  orgId: string,
  key: string,
): Promise<Run | undefined> {
  return (
    await tx
      .select()
      .from(runs)
      .where(and(eq(runs.orgId, orgId), eq(runs.idempotencyKey, key)))
      .limit(1)
  )[0];
}

/** Same key: the same request returns the original run, a different request is an error (never a silent reuse). */
function replayOrConflict(
  existing: Run,
  requestHash: string,
  key: string,
): { run: Run; created: false } {
  if (existing.requestHash !== requestHash) throw new IdempotencyConflictError(key);
  return { run: existing, created: false };
}

async function resolveCases(
  tx: TenantTx,
  orgId: string,
  datasetId: string,
  caseIds: readonly string[] | undefined,
): Promise<Case[]> {
  if (caseIds === undefined) {
    return (await latestRevisions(tx, orgId, datasetId)).filter((c) => c.retiredAt === null);
  }
  const found: Case[] = [];
  for (let i = 0; i < caseIds.length; i += LOOKUP_CHUNK) {
    const chunk = caseIds.slice(i, i + LOOKUP_CHUNK);
    found.push(
      ...(await tx
        .select()
        .from(cases)
        .where(and(eq(cases.orgId, orgId), inArray(cases.id, chunk)))),
    );
  }
  const byId = new Map(found.map((c) => [c.id, c]));
  const ordered = caseIds.map((id) => {
    const c = byId.get(id.toLowerCase());
    if (c === undefined) throw new NotFoundError('case', id);
    return c;
  });
  // R3 (spec §8.5): every case belongs to the run's dataset.
  for (const c of ordered) {
    if (c.datasetId !== datasetId) {
      throw new ProjectMismatchError('R3', `case ${c.id} does not belong to dataset ${datasetId}`);
    }
  }
  // Two revisions of one key would count one logical case twice.
  if (new Set(ordered.map((c) => c.key)).size !== ordered.length) {
    throw new ValidationError('invalid input: caseIds contains two revisions of the same case key');
  }
  return ordered;
}

export function runRepo(tx: TenantTx, orgId: string): RunRepo {
  return {
    createRun: (raw) =>
      guard(async () => {
        const input = parse(createRunInputSchema, raw);
        const key = input.idempotencyKey ?? null;
        const requestHash = createRunRequestHash(input);

        // Replay fast path: skip all resolution when the key was already used.
        if (key !== null) {
          const existing = await findByIdempotencyKey(tx, orgId, key);
          if (existing !== undefined) return replayOrConflict(existing, requestHash, key);
        }

        // Parents. Another tenant's rows are invisible (RLS), so they surface here as NotFound, before any
        // same-project rule is evaluated (SP7).
        const [project] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(and(eq(projects.orgId, orgId), eq(projects.id, input.projectId)))
          .limit(1);
        if (project === undefined) throw new NotFoundError('project', input.projectId);

        const [dataset] = await tx
          .select({ id: datasets.id, projectId: datasets.projectId })
          .from(datasets)
          .where(and(eq(datasets.orgId, orgId), eq(datasets.id, input.datasetId)))
          .limit(1);
        if (dataset === undefined) throw new NotFoundError('dataset', input.datasetId);
        // R1: the run's dataset belongs to the run's project.
        if (dataset.projectId !== input.projectId) {
          throw new ProjectMismatchError(
            'R1',
            `dataset ${input.datasetId} is not in project ${input.projectId}`,
          );
        }

        const [version] = await tx
          .select({ id: agentVersions.id, projectId: agents.projectId })
          .from(agentVersions)
          .innerJoin(
            agents,
            and(eq(agents.orgId, agentVersions.orgId), eq(agents.id, agentVersions.agentId)),
          )
          .where(and(eq(agentVersions.orgId, orgId), eq(agentVersions.id, input.agentVersionId)))
          .limit(1);
        if (version === undefined) throw new NotFoundError('agent version', input.agentVersionId);
        // R2: the run's agent belongs to the run's project.
        if (version.projectId !== input.projectId) {
          throw new ProjectMismatchError(
            'R2',
            `agent version ${input.agentVersionId} is not in project ${input.projectId}`,
          );
        }

        // Pin the manifest BEFORE inserting the run: planned_attempts and suite_hash are NOT NULL and
        // immutable under the app role's grants, so they must be known at INSERT time (spec §3.3, r4).
        const pinned = await resolveCases(tx, orgId, input.datasetId, input.caseIds);
        const planned = plannedAttempts(pinned.length, input.repeats);
        const hash = suiteHash(pinned.map((c) => ({ caseId: c.id, contentHash: c.contentHash })));

        const values = {
          orgId,
          id: uuidv7(),
          projectId: input.projectId,
          datasetId: input.datasetId,
          agentVersionId: input.agentVersionId,
          mode: input.mode,
          repeats: input.repeats,
          suiteHash: hash,
          plannedAttempts: planned,
          engineVersion: input.engineVersion,
          status: 'queued',
          trigger: input.trigger,
          gitSha: input.gitSha ?? null,
          gitRef: input.gitRef ?? null,
          prNumber: input.prNumber ?? null,
          createdBy: input.createdBy ?? null,
          idempotencyKey: key,
          requestHash,
        };
        // Q10: a concurrent call with the same key blocks on the unique index until the winner commits,
        // then gets no row back and falls into the replay branch.
        const [run] =
          key === null
            ? await tx.insert(runs).values(values).returning()
            : await tx
                .insert(runs)
                .values(values)
                .onConflictDoNothing({
                  target: [runs.orgId, runs.idempotencyKey],
                  where: sql`${runs.idempotencyKey} IS NOT NULL`,
                })
                .returning();
        if (run === undefined) {
          const winner = key === null ? undefined : await findByIdempotencyKey(tx, orgId, key);
          if (winner === undefined || key === null) throw new Error('run insert returned no row');
          return replayOrConflict(winner, requestHash, key);
        }

        // The manifest: one row per (case x repeat), in chunks sized from the bind-parameter budget.
        const ordered = [...pinned].sort((a, b) => (a.id < b.id ? -1 : 1));
        const chunkRows = attemptChunkRows();
        let batch: (typeof runAttempts.$inferInsert)[] = [];
        const flush = async (): Promise<void> => {
          if (batch.length > 0) await tx.insert(runAttempts).values(batch);
          batch = [];
        };
        for (const c of ordered) {
          for (let repeatIndex = 0; repeatIndex < input.repeats; repeatIndex++) {
            batch.push({
              orgId,
              id: uuidv7(),
              runId: run.id,
              caseId: c.id,
              repeatIndex,
              status: 'queued',
            });
            if (batch.length === chunkRows) await flush();
          }
        }
        await flush();
        return { run, created: true };
      }),

    get: async (id) =>
      (
        await tx
          .select()
          .from(runs)
          .where(and(eq(runs.orgId, orgId), eq(runs.id, parse(idSchema, id))))
          .limit(1)
      )[0] ?? null,

    // Q1
    list: async (projectId, rawOptions = {}) => {
      const options = parse(listRunsOptions, rawOptions);
      const limit = options.limit ?? DEFAULT_PAGE;
      const after = options.cursor === undefined ? undefined : decodeCursor(options.cursor);
      const rows = await tx
        .select({ run: runs, createdAtText: sql<string>`${runs.createdAt}::text` })
        .from(runs)
        .where(
          and(
            eq(runs.orgId, orgId),
            eq(runs.projectId, parse(idSchema, projectId)),
            after === undefined
              ? undefined
              : sql`(${runs.createdAt}, ${runs.id}) < (${after[0]}::timestamptz, ${after[1]}::uuid)`,
          ),
        )
        .orderBy(desc(runs.createdAt), desc(runs.id))
        .limit(limit + 1);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map((r) => r.run),
        nextCursor:
          rows.length > limit && last !== undefined
            ? encodeCursor(last.createdAtText, last.run.id)
            : null,
      };
    },
  };
}
