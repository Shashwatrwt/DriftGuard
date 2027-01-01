import { boundedJsonSchema, cleanText } from '@driftguard/core';
import { z } from 'zod';

import { RequestValidationError } from './errors.js';
import { toValidationIssues } from './issues.js';

/** M1's run cap is 1,000 repeats, so a sample index is 0..999 (M1 spec section 3.3). */
export const MAX_SAMPLE_INDEX = 999;

/** Adapter family, e.g. `anthropic`. Part of the request and of the recorded entry. */
export const providerIdSchema = z.string().regex(/^[a-z0-9-]{1,64}$/);
const identifier = cleanText.min(1).max(128);

const textPart = z.strictObject({ type: z.literal('text'), text: cleanText });
const toolCallPart = z.strictObject({
  type: z.literal('tool_call'),
  id: identifier,
  name: identifier,
  arguments: boundedJsonSchema,
});
const toolResultPart = z.strictObject({
  type: z.literal('tool_result'),
  toolCallId: identifier,
  content: boundedJsonSchema,
  isError: z.boolean().optional(),
});

const userMessage = z.strictObject({ role: z.literal('user'), content: z.array(textPart).min(1) });
const assistantMessage = z.strictObject({
  role: z.literal('assistant'),
  content: z.array(z.discriminatedUnion('type', [textPart, toolCallPart])).min(1),
});
const toolMessage = z.strictObject({
  role: z.literal('tool'),
  content: z.array(toolResultPart).min(1),
});
const message = z.discriminatedUnion('role', [userMessage, assistantMessage, toolMessage]);

const toolDefinition = z.strictObject({
  name: identifier,
  description: cleanText.max(10_000).optional(),
  inputSchema: boundedJsonSchema,
});

const toolChoice = z.union([
  z.enum(['auto', 'none', 'required']),
  z.strictObject({ tool: identifier }),
]);

const params = z.strictObject({
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  maxOutputTokens: z.number().int().min(1).max(1_000_000).optional(),
  // zod 4: `.int()` accepts safe integers only (an unsafe integer cannot be hashed or replayed exactly).
  seed: z.number().int().optional(),
  stop: z.array(cleanText.min(1).max(128)).max(16).optional(),
});

const responseFormat = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text') }),
  z.strictObject({ type: z.literal('json') }),
  z.strictObject({
    type: z.literal('json_schema'),
    name: identifier,
    schema: boundedJsonSchema,
  }),
]);

/**
 * What is sent to a model, and ONLY that (docs/adr/0020). There is no field for a credential, a header, a base
 * URL, a timeout or an id, so none can reach a hash or a recording. Strict everywhere, and no `.default()`: an
 * absent field stays absent, because a default we invented would be hashed as if the caller had chosen it.
 */
export const providerRequestSchema = z.strictObject({
  provider: providerIdSchema,
  model: cleanText.min(1).max(200),
  system: cleanText.min(1).optional(),
  messages: z.array(message).min(1).max(1_000),
  tools: z.array(toolDefinition).max(128).optional(),
  toolChoice: toolChoice.optional(),
  params: params.optional(),
  responseFormat: responseFormat.optional(),
});
export type ProviderRequest = z.output<typeof providerRequestSchema>;

/** Per-call context. Never hashed, never stored, never sent to the model. */
export interface CallContext {
  /** Which repeat this call is (M1 section 11: the repeat dimension is part of the recording key). */
  sampleIndex: number;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  traceId?: string | undefined;
}

/** Validates untrusted input. Throws `RequestValidationError` carrying paths and codes only, never values. */
export function parseProviderRequest(input: unknown): ProviderRequest {
  const result = providerRequestSchema.safeParse(input);
  if (!result.success) throw new RequestValidationError(toValidationIssues(result.error.issues));
  return result.data;
}
