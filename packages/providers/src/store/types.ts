import type { ProviderRequest } from '../request.js';
import type { ProviderResponse } from '../response.js';

/** The part of a store key that a caller chooses. The org is NOT here: it is bound once, by `forOrg`. */
export interface RecordingKey {
  /** The recording set (`[a-z0-9][a-z0-9-]{0,63}`); M3c uses the id of the run that recorded it. */
  recordingId: string;
  /** `v1-<64 hex>` from `requestHash(request)`. */
  requestHash: string;
  /** Which repeat (integer 0..999): the repeat dimension is part of the key (M1 section 11). */
  sampleIndex: number;
}

/** Facts about the original live call. Not part of the compared bytes. */
export interface RecordingMeta {
  /** ISO-8601 UTC instant of the recording; the caller's injected clock, never read here. */
  recordedAt: string;
  latencyMs: number;
  /** Adapter family that produced the response (`[a-z0-9-]{1,64}`). */
  adapter: string;
}

/** What a caller hands to `putIfAbsent`. There is no orgId: the bound store stamps its own. */
export interface NewRecording extends RecordingKey {
  request: ProviderRequest;
  response: ProviderResponse;
  meta: RecordingMeta;
}

/** What is stored and returned. Exactly these keys, at every level: there is no place for headers or keys. */
export interface RecordedEntry extends NewRecording {
  format: 'driftguard.recording';
  v: 1;
  orgId: string;
}

export interface PutResult {
  /** `true` if this call wrote the entry; `false` if one already existed (first write wins). */
  stored: boolean;
  /** The entry that is in the store now: the winner's, whoever won. */
  entry: RecordedEntry;
}

/**
 * A store bound to ONE org. Its methods take no orgId, so once bound, code cannot name another org (the same
 * shape as `withTenant(orgId, fn)`, ADR 0003). `get` returns `null` only when nothing is stored; a stored entry
 * that is corrupt, misfiled or tampered with throws `RecordingIntegrityError`, it is never a silent miss.
 * Malformed key components throw `InvalidRecordingKeyError` before any I/O.
 */
export interface OrgRecordingStore {
  readonly orgId: string;
  get(key: RecordingKey): Promise<RecordedEntry | null>;
  putIfAbsent(recording: NewRecording): Promise<PutResult>;
}

export interface RecordingStore {
  /** Throws `InvalidRecordingKeyError('orgId')` unless `orgId` is a lowercase UUID. */
  forOrg(orgId: string): OrgRecordingStore;
}
