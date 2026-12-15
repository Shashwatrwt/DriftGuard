import {
  agentConfigSchema,
  boundedJsonSchema,
  caseCheckSchema,
  gateModeSchema,
  gatePolicySchema,
  resultStatusSchema,
  tagsSchema,
} from '@driftguard/core';
import { z } from 'zod';

/** Zod schemas for repository inputs (CLAUDE.md: validate all external input with Zod at the boundary). */
export const idSchema = z.uuid();
const slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'lowercase letters, digits and single hyphens');
const name = z.string().min(1).max(200);
const description = z.string().max(10_000).nullable();

export const createOrgInput = z.strictObject({ slug, name });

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
  key: z.string().min(1).max(256),
  input: boundedJsonSchema,
  expected: boundedJsonSchema.nullable().optional(),
  checks: z.array(caseCheckSchema).max(100).default([]),
  gateMode: gateModeSchema.default('statistical'),
  tags: tagsSchema.default([]),
});

export const getOrCreateAgentVersionInput = z.strictObject({
  agentId: idSchema,
  config: agentConfigSchema,
  gitSha: z.string().min(1).max(64).nullable().optional(),
});

export const insertResultInput = z
  .strictObject({
    attemptId: idSchema,
    checkName: z.string().min(1).max(128),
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
