import { canonicalJson } from '@driftguard/core';

import { parseProviderResponse } from './response.js';
import type { ProviderCall } from './response.js';

const encoder = new TextEncoder();

/**
 * Canonical JSON text of a response: keys sorted, no whitespace, every field of `ProviderResponse` (text, tool
 * calls WITH their ids, finish reason, usage, resolved model). This is the form that replay must reproduce
 * byte for byte. Throws `TypeError` (fixed message, no values) for input that is not a valid response: the strict
 * schema also means latency, timestamps and origin cannot ride inside these bytes.
 */
export function canonicalResponseString(input: unknown): string {
  const parsed = parseProviderResponse(input);
  if (!parsed.ok) throw new TypeError('invalid provider response');
  return canonicalJson(parsed.value);
}

/** UTF-8 bytes of `canonicalResponseString`: what "byte-identical replay" compares. A fresh array each call. */
export function canonicalResponseBytes(input: unknown): Uint8Array {
  return encoder.encode(canonicalResponseString(input));
}

/**
 * The compared bytes of a call: its response only. `meta` (latency, origin, the recorded latency, the request
 * hash) is excluded on purpose: a replay is fast and says `recorded`, and neither must change the bytes.
 */
export function canonicalCallBytes(call: ProviderCall): Uint8Array {
  return canonicalResponseBytes(call.response);
}
