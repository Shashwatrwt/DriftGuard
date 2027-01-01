import { boundedJsonSchema, cleanText, err, ok } from '@driftguard/core';
import type { Result } from '@driftguard/core';
import { z } from 'zod';

import type { ValidationIssue } from './errors.js';
import { toValidationIssues } from './issues.js';

export const FINISH_REASONS = ['stop', 'length', 'tool_calls', 'content_filter', 'other'] as const;

const identifier = cleanText.min(1).max(128);
const tokenCount = z.number().int().min(0).nullable();

/**
 * What a model returned (docs/adr/0020). Strict, all fields required, so a response that smuggles a `headers`
 * or `request` object is refused rather than stored. `finishReason: 'content_filter'` is an OUTPUT-side filter
 * on a completion that exists; an input-side refusal is a `ProviderError('content_filter')` instead.
 */
export const providerResponseSchema = z.strictObject({
  text: cleanText,
  toolCalls: z
    .array(z.strictObject({ id: identifier, name: identifier, arguments: boundedJsonSchema }))
    .max(128),
  finishReason: z.enum(FINISH_REASONS),
  usage: z.strictObject({ inputTokens: tokenCount, outputTokens: tokenCount }),
  resolvedModel: cleanText.min(1).max(200).nullable(),
});
export type ProviderResponse = z.output<typeof providerResponseSchema>;

/**
 * Facts about ONE call that are not part of what the model said. They are never hashed, never compared for
 * byte-identity and never stored inside the response: latency, timestamps and origin differ between a live call
 * and its replay by design.
 */
export interface CallMeta {
  origin: 'live' | 'recorded';
  /** The cache key of the request (`v1-<hex>`), so a caller can log or store it without re-hashing. */
  requestHash: string;
  /** How long THIS call took (a replay is fast). */
  latencyMs: number;
  /** For `origin: 'recorded'`: the latency of the original live call, kept in the entry's meta. */
  recordedLatencyMs?: number | undefined;
}

export interface ProviderCall {
  response: ProviderResponse;
  meta: CallMeta;
}

/** Validates an untrusted response (from an inner provider or a stored entry). Issues carry no values. */
export function parseProviderResponse(input: unknown): Result<ProviderResponse, ValidationIssue[]> {
  const result = providerResponseSchema.safeParse(input);
  return result.success ? ok(result.data) : err(toValidationIssues(result.error.issues));
}
