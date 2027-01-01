import { canonicalJson } from '@driftguard/core';
import { z } from 'zod';

import { RecordingIntegrityError } from '../errors.js';
import { requestHash, withoutUndefined } from '../request-hash.js';
import { MAX_SAMPLE_INDEX, providerIdSchema, providerRequestSchema } from '../request.js';
import { providerResponseSchema } from '../response.js';
import {
  ORG_ID_PATTERN,
  RECORDING_ID_PATTERN,
  REQUEST_HASH_PATTERN,
  assertRecordingKey,
} from './keys.js';
import type { NewRecording, RecordedEntry, RecordingKey } from './types.js';

const recordingMetaSchema = z.strictObject({
  recordedAt: z.iso.datetime(),
  latencyMs: z.number().int().min(0),
  adapter: providerIdSchema,
});

/** What a caller may hand to `putIfAbsent`. Strict at every level: there is no place for a header or a key. */
export const newRecordingSchema = z.strictObject({
  recordingId: z.string().regex(RECORDING_ID_PATTERN),
  requestHash: z.string().regex(REQUEST_HASH_PATTERN),
  sampleIndex: z.number().int().min(0).max(MAX_SAMPLE_INDEX),
  request: providerRequestSchema,
  response: providerResponseSchema,
  meta: recordingMetaSchema,
});

/** What is stored. The same strict schema plus the stamp the store adds. */
export const entrySchema = z.strictObject({
  format: z.literal('driftguard.recording'),
  v: z.literal(1),
  orgId: z.string().regex(ORG_ID_PATTERN),
  ...newRecordingSchema.shape,
});

/**
 * Turns a caller's recording into the entry to store, stamped with the bound org. Checks, in order: the key
 * components (`InvalidRecordingKeyError`), the strict schema (`TypeError` with a fixed message, no values), and
 * that the request really hashes to the given key (`RecordingIntegrityError('hash_mismatch')`). The result is a
 * deep copy, so it shares nothing with the caller's objects.
 */
export function buildEntry(orgId: string, recording: unknown): RecordedEntry {
  assertRecordingKey(recording);
  const parsed = newRecordingSchema.safeParse(recording);
  if (!parsed.success) throw new TypeError('invalid recording');
  const data = withoutUndefined(parsed.data) as NewRecording;
  if (requestHash(data.request) !== data.requestHash) {
    throw new RecordingIntegrityError('hash_mismatch');
  }
  return { format: 'driftguard.recording', v: 1, orgId, ...data };
}

/** The stored form: canonical JSON, so equal entries are equal bytes. */
export function serializeEntry(entry: RecordedEntry): string {
  return canonicalJson(entry);
}

/** Reads stored text back. Never returns a silent miss: bad text is `unparsable`, a bad shape is `schema`. */
export function parseEntry(text: string): RecordedEntry {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new RecordingIntegrityError('unparsable');
  }
  const parsed = entrySchema.safeParse(raw);
  if (!parsed.success) throw new RecordingIntegrityError('schema');
  return withoutUndefined(parsed.data) as RecordedEntry;
}

/**
 * Defence in depth on every read, for every store: the entry must belong to the bound org and to the key it was
 * found under, and its request must still hash to that key. An entry copied into another org's location, or
 * edited in place, is refused instead of returned.
 */
export function verifyEntry(
  entry: RecordedEntry,
  expected: RecordingKey & { orgId: string },
): void {
  if (entry.orgId !== expected.orgId) throw new RecordingIntegrityError('org_mismatch');
  if (entry.recordingId !== expected.recordingId) {
    throw new RecordingIntegrityError('recording_mismatch');
  }
  if (entry.sampleIndex !== expected.sampleIndex) {
    throw new RecordingIntegrityError('sample_mismatch');
  }
  if (
    entry.requestHash !== expected.requestHash ||
    requestHash(entry.request) !== expected.requestHash
  ) {
    throw new RecordingIntegrityError('hash_mismatch');
  }
}
