import {
  canonicalJson,
  cleanText,
  runModeSchema,
  runTriggerSchema,
  sha256Hex,
} from '@driftguard/core';
import { z } from 'zod';

import { EmptyManifestError, ValidationError } from '../errors.js';
import { MAX_PLANNED_ATTEMPTS, MAX_REPEATS } from '../limits.js';
import { idSchema } from './inputs.js';
import type { CreateRunInput } from './types.js';

const parsedSchema = z.strictObject({
  projectId: idSchema,
  datasetId: idSchema,
  agentVersionId: idSchema,
  mode: runModeSchema,
  repeats: z.number().int().min(1).max(MAX_REPEATS),
  trigger: runTriggerSchema,
  engineVersion: cleanText.min(1).max(200),
  caseIds: z
    .array(idSchema)
    .min(1)
    .max(MAX_PLANNED_ATTEMPTS)
    .refine(
      (ids) => new Set(ids.map((i) => i.toLowerCase())).size === ids.length,
      'duplicate case ids',
    )
    .optional(),
  gitSha: cleanText.min(1).max(64).nullable().optional(),
  gitRef: cleanText.min(1).max(255).nullable().optional(),
  prNumber: z.number().int().positive().nullable().optional(),
  createdBy: cleanText.min(1).max(255).nullable().optional(),
  idempotencyKey: cleanText.min(1).max(255).nullable().optional(),
});

/** Boundary schema for `runs.createRun`. Output is assignable to `CreateRunInput` (checked by the return type below). */
export const createRunInputSchema: z.ZodType<CreateRunInput> = parsedSchema;

/**
 * sha256 over the canonical, normalised request, stored as `runs.request_hash`. The idempotency key itself is
 * excluded; case ids are a set (sorted, lower-cased); absent and null optional fields are the same request.
 */
export function createRunRequestHash(input: CreateRunInput): string {
  return sha256Hex(
    canonicalJson({
      projectId: input.projectId.toLowerCase(),
      datasetId: input.datasetId.toLowerCase(),
      agentVersionId: input.agentVersionId.toLowerCase(),
      mode: input.mode,
      repeats: input.repeats,
      trigger: input.trigger,
      engineVersion: input.engineVersion,
      caseIds:
        input.caseIds === undefined ? null : input.caseIds.map((i) => i.toLowerCase()).sort(),
      gitSha: input.gitSha ?? null,
      gitRef: input.gitRef ?? null,
      prNumber: input.prNumber ?? null,
      createdBy: input.createdBy ?? null,
    }),
  );
}

/** cases x repeats; an empty case set and a manifest above MAX_PLANNED_ATTEMPTS are rejected. */
export function plannedAttempts(caseCount: number, repeats: number): number {
  if (caseCount === 0) throw new EmptyManifestError();
  const planned = caseCount * repeats;
  if (planned > MAX_PLANNED_ATTEMPTS) {
    throw new ValidationError(
      `the run would plan ${String(planned)} attempts; the limit is ${String(MAX_PLANNED_ATTEMPTS)}`,
    );
  }
  return planned;
}
