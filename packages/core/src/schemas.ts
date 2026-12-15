import { z } from 'zod';

import { canonicalJson } from './canonical-json.js';
import { onInconclusiveSchema } from './enums.js';
import { MAX_JSON_BYTES, MAX_JSON_DEPTH } from './json.js';
import type { JsonValue } from './json.js';

/** Returns a problem description, or null when `value` is JSON within the depth limit. */
function jsonProblem(value: unknown, depth: number): string | null {
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return null;
    case 'number':
      return Number.isFinite(value) ? null : 'non-finite number';
    case 'object': {
      if (value === null) return null;
      if (depth >= MAX_JSON_DEPTH) return `nesting deeper than ${String(MAX_JSON_DEPTH)}`;
      if (Array.isArray(value)) {
        for (const item of value as unknown[]) {
          const problem = jsonProblem(item, depth + 1);
          if (problem !== null) return problem;
        }
        return null;
      }
      const proto = Object.getPrototypeOf(value) as unknown;
      if (proto !== Object.prototype && proto !== null) return 'non-plain object';
      for (const item of Object.values(value)) {
        const problem = jsonProblem(item, depth + 1);
        if (problem !== null) return problem;
      }
      return null;
    }
    case 'undefined':
    case 'bigint':
    case 'function':
    case 'symbol':
      return `${typeof value} is not JSON`;
  }
}

/**
 * Untrusted JSON (spec §2.6): JSON types only, nesting at most MAX_JSON_DEPTH, canonical size at most
 * MAX_JSON_BYTES. Depth is checked before anything recursive runs, so a hostile 100,000-deep array is
 * rejected cleanly instead of overflowing the stack. The database CHECK stays as the backstop.
 */
export const boundedJsonSchema = z.unknown().superRefine((value, ctx) => {
  const problem = jsonProblem(value, 0);
  if (problem !== null) {
    ctx.addIssue({ code: 'custom', message: `not acceptable JSON: ${problem}` });
    return;
  }
  if (Buffer.byteLength(canonicalJson(value), 'utf8') > MAX_JSON_BYTES) {
    ctx.addIssue({ code: 'custom', message: `JSON larger than ${String(MAX_JSON_BYTES)} bytes` });
  }
}) as unknown as z.ZodType<JsonValue>;

/** `projects.gate_policy`. M1 stores only `on_inconclusive`; M5 adds tolerances (unknown keys are rejected). */
export const gatePolicySchema = z.strictObject({
  schema_version: z.literal(1).default(1),
  on_inconclusive: onInconclusiveSchema.default('neutral'),
});
export type GatePolicy = z.output<typeof gatePolicySchema>;

/** A deterministic check spec on a case. M1 validates the shape only; M3's check engine narrows `kind`/`params`. */
export const caseCheckSchema = z.strictObject({
  name: z.string().min(1).max(128),
  kind: z.string().min(1).max(64),
  params: z.record(z.string(), boundedJsonSchema).default({}),
});
export type CaseCheck = z.output<typeof caseCheckSchema>;

/** Free-form labels. A set: stored sorted and de-duplicated so order cannot change `content_hash`. */
export const tagsSchema = z
  .array(z.string().min(1).max(64))
  .max(32)
  .transform((tags) => [...new Set(tags)].sort());

export const agentToolSchema = z.strictObject({
  name: z.string().min(1).max(128),
  description: z.string().max(10_000).optional(),
  schema: boundedJsonSchema.optional(),
});
export type AgentTool = z.output<typeof agentToolSchema>;

/** `agent_versions.config`. M1 shape only: prompt, pinned model id, params, tool list. M3 may extend it. */
export const agentConfigSchema = z
  .strictObject({
    prompt: z.string().min(1),
    model: z.string().min(1).max(200),
    params: z.record(z.string(), boundedJsonSchema).default({}),
    tools: z.array(agentToolSchema).default([]),
  })
  .superRefine((config, ctx) => {
    if (Buffer.byteLength(canonicalJson(config), 'utf8') > MAX_JSON_BYTES) {
      ctx.addIssue({
        code: 'custom',
        message: `config larger than ${String(MAX_JSON_BYTES)} bytes`,
      });
    }
  });
export type AgentConfig = z.output<typeof agentConfigSchema>;
