import {
  agentConfigSchema,
  boundedJsonSchema,
  caseCheckSchema,
  cleanText,
  gateModeSchema,
  gatePolicySchema,
  orgRoleSchema,
  resultStatusSchema,
  runModeSchema,
  runStatusSchema,
  tagsSchema,
} from '@driftguard/core';
import { z } from 'zod';

/** Zod schemas for repository inputs (CLAUDE.md: validate all external input with Zod at the boundary). */
export const idSchema = z.uuid();
const slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'lowercase letters, digits and single hyphens');
const name = cleanText.min(1).max(200);
const description = cleanText.max(10_000).nullable();

export const createOrgInput = z.strictObject({ slug, name });
/** Org rename (M2c-1): the name only. The slug is immutable and the app role holds `UPDATE (name)` alone. */
export const updateOrgInput = z.strictObject({ name });

/**
 * Member management (M2c-2). A `userId` that is not a UUID never reaches this schema: the repository answers NotFound
 * for it first, like `withMember` does for a malformed org id. `sessionCreatedAt` must be a valid Date.
 */
const sessionCreatedAt = z.date().refine((d) => !Number.isNaN(d.getTime()), 'invalid date');
export const changeRoleInput = z.strictObject({
  userId: idSchema,
  role: orgRoleSchema,
  sessionCreatedAt,
});
export const removeMemberInput = z.strictObject({ userId: idSchema, sessionCreatedAt });

export const createProjectInput = z.strictObject({
  slug,
  name,
  gatePolicy: gatePolicySchema.optional(),
});
export const updateProjectInput = z.strictObject({
  name: name.optional(),
  gatePolicy: gatePolicySchema.optional(),
  archivedAt: z.date().nullable().optional(),
});

export const createDatasetInput = z.strictObject({
  projectId: idSchema,
  name,
  description: description.optional(),
});
export const updateDatasetInput = z.strictObject({
  name: name.optional(),
  description: description.optional(),
  archivedAt: z.date().nullable().optional(),
});

export const createAgentInput = z.strictObject({
  projectId: idSchema,
  name,
  description: description.optional(),
});
export const updateAgentInput = z.strictObject({
  name: name.optional(),
  description: description.optional(),
});

export const createCaseRevisionInput = z.strictObject({
  datasetId: idSchema,
  key: cleanText.min(1).max(256),
  input: boundedJsonSchema,
  expected: boundedJsonSchema.nullable().optional(),
  checks: z.array(caseCheckSchema).max(100).default([]),
  gateMode: gateModeSchema.default('statistical'),
  tags: tagsSchema.default([]),
});

export const getOrCreateAgentVersionInput = z.strictObject({
  agentId: idSchema,
  config: agentConfigSchema,
  gitSha: cleanText.min(1).max(64).nullable().optional(),
});

export const insertResultInput = z
  .strictObject({
    attemptId: idSchema,
    checkName: cleanText.min(1).max(128),
    status: resultStatusSchema,
    score: z.number().min(0).max(1).nullable().optional(),
    passed: z.boolean().nullable().optional(),
    details: boundedJsonSchema.nullable().optional(),
  })
  .superRefine((r, ctx) => {
    if ((r.status === 'ok') !== (r.score !== null && r.score !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['score'],
        message: "score is required exactly when status is 'ok'",
      });
    }
  });

export const listRunsOptions = z.strictObject({
  limit: z.number().int().min(1).max(200).optional(),
  cursor: z.string().min(1).max(512).optional(),
});

/** Q9 and Q13 page sizes (defaults live next to the queries). */
export const listForPrOptions = z.strictObject({
  limit: z.number().int().min(1).max(200).optional(),
});
export const historyOptions = z.strictObject({
  limit: z.number().int().min(1).max(500).optional(),
});
export const prNumberSchema = z.number().int().min(1).max(2_147_483_647);

/** Q2. A suite hash is 64 lowercase hex characters (SHA-256); `minRepeats` is bounded like `repeats`. */
export const findBaselineInput = z.strictObject({
  projectId: idSchema,
  agentVersionId: idSchema,
  suiteHash: z.string().regex(/^[0-9a-f]{64}$/, '64 lowercase hex characters'),
  mode: runModeSchema,
  minRepeats: z.number().int().min(1).max(1_000),
});

/** Q4 / Q4t / Q5 / Q14. */
export const checkNameSchema = cleanText.min(1).max(128);
export const scoreOptions = z.strictObject({ tag: cleanText.min(1).max(64).optional() });

/** `runs.transition`: an error message is only meaningful for a run that did not complete. */
export const transitionInput = z
  .strictObject({
    runId: idSchema,
    to: runStatusSchema,
    error: cleanText.min(1).max(10_000).optional(),
  })
  .superRefine((t, ctx) => {
    if (t.error !== undefined && t.to !== 'failed' && t.to !== 'canceled') {
      ctx.addIssue({
        code: 'custom',
        path: ['error'],
        message: "an error message is only allowed with 'failed' or 'canceled'",
      });
    }
  });
