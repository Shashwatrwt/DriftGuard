import { InvalidRecordingKeyError } from '../errors.js';
import { MAX_SAMPLE_INDEX } from '../request.js';
import type { RecordingKey } from './types.js';

export const ORG_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const RECORDING_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const REQUEST_HASH_PATTERN = /^v1-[0-9a-f]{64}$/;

/**
 * The one validator for store key components, shared by every store. Each failure names the field and never the
 * value: a key component can be attacker-chosen. Runs before any I/O, so a bad key can never reach a path.
 */
export function assertOrgId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !ORG_ID_PATTERN.test(value)) {
    throw new InvalidRecordingKeyError('orgId');
  }
}

export function assertRecordingKey(value: unknown): asserts value is RecordingKey {
  const key: Record<string, unknown> =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const { recordingId, requestHash, sampleIndex } = key;
  assertRecordingId(recordingId);
  if (typeof requestHash !== 'string' || !REQUEST_HASH_PATTERN.test(requestHash)) {
    throw new InvalidRecordingKeyError('requestHash');
  }
  assertSampleIndex(sampleIndex);
}

export function assertRecordingId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !RECORDING_ID_PATTERN.test(value)) {
    throw new InvalidRecordingKeyError('recordingId');
  }
}

export function assertSampleIndex(value: unknown): asserts value is number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_SAMPLE_INDEX
  ) {
    throw new InvalidRecordingKeyError('sampleIndex');
  }
}
