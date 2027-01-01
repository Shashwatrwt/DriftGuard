export const PROVIDER_ERROR_KINDS = [
  'timeout',
  'rate_limit',
  'unavailable',
  'auth',
  'invalid_request',
  'content_filter',
  'unknown',
] as const;
export type ProviderErrorKind = (typeof PROVIDER_ERROR_KINDS)[number];

/**
 * Derived from the kind, never passed in, so an inconsistent error cannot be built. M3d retries exactly the
 * `retryable` kinds; `unknown` is NOT retried, so a failure we failed to classify reaches the dead-letter queue
 * instead of being hammered (docs/adr/0020).
 */
const RETRYABLE: Readonly<Record<ProviderErrorKind, boolean>> = Object.freeze({
  timeout: true,
  rate_limit: true,
  unavailable: true,
  auth: false,
  invalid_request: false,
  content_filter: false,
  unknown: false,
});

/**
 * The message of a `ProviderError` is one of these literals and nothing else. It is never built from provider
 * text (an SDK error message can quote a request, a header or a key), so provider text cannot reach a log line,
 * a DLQ row or a recording through the message.
 */
const MESSAGES: Readonly<Record<ProviderErrorKind, string>> = Object.freeze({
  timeout: 'provider call timed out',
  rate_limit: 'provider rate limit reached',
  unavailable: 'provider temporarily unavailable',
  auth: 'provider rejected the credentials',
  invalid_request: 'provider rejected the request as invalid',
  content_filter: 'provider refused the request (content filter)',
  unknown: 'provider call failed for an unclassified reason',
});

const PROVIDER_ID = /^[a-z0-9-]{1,64}$/;

function invalidField(field: string): RangeError {
  // The field name only: the rejected value may be provider text.
  return new RangeError(`invalid ProviderError field: ${field}`);
}

/** Error classes show their own name in stacks and logs; the name lives on the prototype, not on each instance. */
function named(ctor: abstract new (...args: never[]) => Error, name: string): void {
  Object.defineProperty(ctor.prototype, 'name', {
    value: name,
    writable: true,
    configurable: true,
  });
}

export interface ProviderErrorInit {
  kind: ProviderErrorKind;
  /** Adapter family, `[a-z0-9-]{1,64}`. */
  provider: string;
  /** The only provider-side detail kept: an HTTP status, 100..599. */
  httpStatus?: number | undefined;
  /** Provider's retry hint in whole milliseconds, if it gave one. */
  retryAfterMs?: number | undefined;
}

/**
 * A failed provider call. It keeps NO raw cause, no response and no headers: the constructor reads exactly the
 * four fields of `ProviderErrorInit` and ignores anything else it is handed. An adapter maps its SDK error to a
 * kind and (at most) an HTTP status and drops the rest.
 */
export class ProviderError extends Error {
  declare readonly kind: ProviderErrorKind;
  declare readonly retryable: boolean;
  declare readonly provider: string;
  declare readonly httpStatus?: number;
  declare readonly retryAfterMs?: number;

  constructor(init: ProviderErrorInit) {
    const kind = init.kind;
    if (!(PROVIDER_ERROR_KINDS as readonly string[]).includes(kind)) throw invalidField('kind');
    if (typeof init.provider !== 'string' || !PROVIDER_ID.test(init.provider)) {
      throw invalidField('provider');
    }
    const { httpStatus, retryAfterMs } = init;
    if (
      httpStatus !== undefined &&
      !(Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599)
    ) {
      throw invalidField('httpStatus');
    }
    if (retryAfterMs !== undefined && !(Number.isInteger(retryAfterMs) && retryAfterMs >= 0)) {
      throw invalidField('retryAfterMs');
    }
    super(MESSAGES[kind]);
    this.kind = kind;
    this.retryable = RETRYABLE[kind];
    this.provider = init.provider;
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }

  toJSON(): Record<string, unknown> {
    return {
      kind: this.kind,
      retryable: this.retryable,
      provider: this.provider,
      message: this.message,
      ...(this.httpStatus === undefined ? {} : { httpStatus: this.httpStatus }),
      ...(this.retryAfterMs === undefined ? {} : { retryAfterMs: this.retryAfterMs }),
    };
  }
}
named(ProviderError, 'ProviderError');

export interface CacheMissInit {
  keyVersion: string;
  recordingId: string;
  requestHash: string;
  sampleIndex: number;
  provider: string;
  model: string;
}

/**
 * Replay found no recording for the request. Deliberately NOT a `ProviderError`: generic retry and dead-letter
 * handling must not treat a missing recording as a transient provider failure (M3d fails the run on it). It
 * carries the key, never the prompt, so it is safe to log.
 */
export class CacheMissError extends Error {
  declare readonly keyVersion: string;
  declare readonly recordingId: string;
  declare readonly requestHash: string;
  declare readonly sampleIndex: number;
  declare readonly provider: string;
  declare readonly model: string;

  constructor(init: CacheMissInit) {
    super(
      `no recording for sample ${String(init.sampleIndex)} of request ${init.requestHash} in recording ${init.recordingId}`,
    );
    this.keyVersion = init.keyVersion;
    this.recordingId = init.recordingId;
    this.requestHash = init.requestHash;
    this.sampleIndex = init.sampleIndex;
    this.provider = init.provider;
    this.model = init.model;
  }
}
named(CacheMissError, 'CacheMissError');

export type IntegrityReason =
  | 'schema'
  | 'unparsable'
  | 'org_mismatch'
  | 'recording_mismatch'
  | 'sample_mismatch'
  | 'hash_mismatch';

/** A stored recording is corrupt, misfiled or tampered with. Never a silent miss. Carries the reason only. */
export class RecordingIntegrityError extends Error {
  declare readonly reason: IntegrityReason;

  constructor(reason: IntegrityReason) {
    super(`recording failed its integrity check: ${reason}`);
    this.reason = reason;
  }
}
named(RecordingIntegrityError, 'RecordingIntegrityError');

export type RecordingKeyField = 'orgId' | 'recordingId' | 'requestHash' | 'sampleIndex';

/** A store key component is malformed. Names the field, never the value (it may be attacker-chosen). */
export class InvalidRecordingKeyError extends Error {
  declare readonly field: RecordingKeyField;

  constructor(field: RecordingKeyField) {
    super(`invalid recording key: ${field}`);
    this.field = field;
  }
}
named(InvalidRecordingKeyError, 'InvalidRecordingKeyError');

export interface ValidationIssue {
  path: string;
  code: string;
}

/** A request failed its schema. Carries paths and codes only, never a value. */
export class RequestValidationError extends Error {
  declare readonly issues: readonly ValidationIssue[];

  constructor(issues: readonly ValidationIssue[]) {
    super(`provider request failed validation: ${String(issues.length)} issue(s)`);
    this.issues = issues.map((issue) => ({ path: issue.path, code: issue.code }));
  }
}
named(RequestValidationError, 'RequestValidationError');
