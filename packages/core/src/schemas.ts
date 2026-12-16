import { z } from 'zod';

import { canonicalJson } from './canonical-json.js';
import { onInconclusiveSchema } from './enums.js';
import { MAX_JSON_BYTES, MAX_JSON_DEPTH, MAX_JSONB_TEXT_BYTES } from './json.js';
import type { JsonValue } from './json.js';
import { jsonbTextBytes } from './jsonb-text.js';
import { cleanText, isCleanText } from './text.js';

/**
 * Returns a problem description, or null when `root` is JSON of acceptable shape: JSON types only, finite
 * numbers, clean text in every string and key (see `isCleanText`), nesting at most MAX_JSON_DEPTH, and no more
 * than MAX_JSON_BYTES values (each value costs at least one byte of compact JSON, so more cannot fit).
 *
 * ITERATIVE with an explicit stack, and it stops at the first violation: a hostile 100,000-deep array is
 * rejected after MAX_JSON_DEPTH + 1 steps, without recursion and without a stack overflow. Everything that
 * recurses (canonicalJson, the database) runs only after this has returned null.
 */
function jsonProblem(root: unknown): string | null {
  const stack: [value: unknown, depth: number][] = [[root, 0]];
  let values = 1;
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const [value, depth] = item;
    switch (typeof value) {
      case 'string':
        if (!isCleanText(value)) return 'string is not well-formed text (NUL or lone surrogate)';
        break;
      case 'boolean':
        break;
      case 'number':
        if (!Number.isFinite(value)) return 'non-finite number';
        break;
      case 'object': {
        if (value === null) break;
        if (depth >= MAX_JSON_DEPTH) return `nesting deeper than ${String(MAX_JSON_DEPTH)}`;
        let children: [key: string | null, child: unknown][];
        if (Array.isArray(value)) {
          children = (value as unknown[]).map((child) => [null, child]);
        } else {
          const proto = Object.getPrototypeOf(value) as unknown;
          if (proto !== Object.prototype && proto !== null) return 'non-plain object';
          children = Object.entries(value);
          for (const [key] of children) {
            if (key !== null && !isCleanText(key))
              return 'key is not well-formed text (NUL or lone surrogate)';
          }
        }
        values += children.length;
        if (values > MAX_JSON_BYTES) return `more than ${String(MAX_JSON_BYTES)} values`;
        for (const [, child] of children) stack.push([child, depth + 1]);
        break;
      }
      case 'undefined':
      case 'bigint':
      case 'function':
      case 'symbol':
        return `${typeof value} is not JSON`;
    }
  }
  return null;
}

/**
 * Untrusted JSON (spec §2.6): JSON types only, clean text, nesting at most MAX_JSON_DEPTH, canonical size at
 * most MAX_JSON_BYTES. Shape (depth, text, value count) is checked first and iteratively; only a value that
 * passed is canonicalised to measure its size, so the recursion in canonicalJson is bounded by MAX_JSON_DEPTH.
 * The database CHECK stays as the backstop.
 */
export const boundedJsonSchema = z.unknown().superRefine((value, ctx) => {
  const problem = jsonProblem(value);
  if (problem !== null) {
    ctx.addIssue({ code: 'custom', message: `not acceptable JSON: ${problem}` });
    return;
  }
  if (Buffer.byteLength(canonicalJson(value), 'utf8') > MAX_JSON_BYTES) {
    ctx.addIssue({ code: 'custom', message: `JSON larger than ${String(MAX_JSON_BYTES)} bytes` });
    return;
  }
  // The database CHECK measures jsonb::text, not compact JSON. Refuse here what it would refuse there, so the
  // CHECK stays a backstop and never turns valid input into a raw constraint error (ADR 0005).
  if (jsonbTextBytes(value as JsonValue) > MAX_JSONB_TEXT_BYTES) {
    ctx.addIssue({
      code: 'custom',
      message: `JSON larger than ${String(MAX_JSONB_TEXT_BYTES)} bytes in the database's jsonb text form (numbers with large exponents are printed in full)`,
    });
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
  name: cleanText.min(1).max(128),
  kind: cleanText.min(1).max(64),
  params: z.record(cleanText, boundedJsonSchema).default({}),
});
export type CaseCheck = z.output<typeof caseCheckSchema>;

/** Free-form labels. A set: stored sorted and de-duplicated so order cannot change `content_hash`. */
export const tagsSchema = z
  .array(cleanText.min(1).max(64))
  .max(32)
  .transform((tags) => [...new Set(tags)].sort());

export const agentToolSchema = z.strictObject({
  name: cleanText.min(1).max(128),
  description: cleanText.max(10_000).optional(),
  schema: boundedJsonSchema.optional(),
});
export type AgentTool = z.output<typeof agentToolSchema>;

/** `agent_versions.config`. M1 shape only: prompt, pinned model id, params, tool list. M3 may extend it. */
export const agentConfigSchema = z
  .strictObject({
    prompt: cleanText.min(1),
    model: cleanText.min(1).max(200),
    params: z.record(cleanText, boundedJsonSchema).default({}),
    tools: z.array(agentToolSchema).default([]),
  })
  .superRefine((config, ctx) => {
    // Zod runs this even when a field above failed. Never canonicalise a value that did not pass the shape
    // check (a hostile 100,000-deep `params` would overflow canonicalJson's recursion); the field schemas
    // have already reported the problem.
    if (jsonProblem(config) !== null) return;
    if (Buffer.byteLength(canonicalJson(config), 'utf8') > MAX_JSON_BYTES) {
      ctx.addIssue({
        code: 'custom',
        message: `config larger than ${String(MAX_JSON_BYTES)} bytes`,
      });
    }
  });
export type AgentConfig = z.output<typeof agentConfigSchema>;
