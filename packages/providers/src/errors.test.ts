import { describe, expect, expectTypeOf, it } from 'vitest';

import { CANARY } from '../test-support/fixtures.js';
import {
  CacheMissError,
  InvalidRecordingKeyError,
  PROVIDER_ERROR_KINDS,
  ProviderError,
  RecordingIntegrityError,
  RequestValidationError,
} from './errors.js';
import type { ProviderErrorInit, ProviderErrorKind } from './errors.js';

// Oracles are literals: the requirement, written by hand, never read from src.
const RETRYABLE: Record<ProviderErrorKind, boolean> = {
  timeout: true,
  rate_limit: true,
  unavailable: true,
  auth: false,
  invalid_request: false,
  content_filter: false,
  unknown: false,
};

const MESSAGE: Record<ProviderErrorKind, string> = {
  timeout: 'provider call timed out',
  rate_limit: 'provider rate limit reached',
  unavailable: 'provider temporarily unavailable',
  auth: 'provider rejected the credentials',
  invalid_request: 'provider rejected the request as invalid',
  content_filter: 'provider refused the request (content filter)',
  unknown: 'provider call failed for an unclassified reason',
};

const KINDS = Object.keys(RETRYABLE) as ProviderErrorKind[];

describe('E1 retryable oracle (M3d retries on this)', () => {
  it('the oracle and the kind list cover each other exactly (totality both ways)', () => {
    expect([...PROVIDER_ERROR_KINDS].sort()).toEqual([...KINDS].sort());
    expect(KINDS).toHaveLength(7);
  });

  it.each(KINDS)('%s: retryable is %s per the oracle', (kind) => {
    const error = new ProviderError({ kind, provider: 'fake' });
    expect(error.kind).toBe(kind);
    expect(error.retryable).toBe(RETRYABLE[kind]);
  });

  it('is an Error named ProviderError', () => {
    const error = new ProviderError({ kind: 'timeout', provider: 'fake' });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ProviderError');
  });
});

describe('E2 retryable cannot be passed in (type level)', () => {
  it('the constructor input has no retryable, cause, message or headers field', () => {
    type Init = ConstructorParameters<typeof ProviderError>[0];
    expectTypeOf<Init>().not.toHaveProperty('retryable');
    expectTypeOf<Init>().not.toHaveProperty('cause');
    expectTypeOf<Init>().not.toHaveProperty('message');
    expectTypeOf<Init>().not.toHaveProperty('headers');
    expectTypeOf<Init>().toEqualTypeOf<ProviderErrorInit>();
  });
});

describe('E3 no raw cause, fixed message, validated fields', () => {
  it('ignores smuggled cause, message and headers at runtime', () => {
    const hostile = {
      kind: 'rate_limit',
      provider: 'fake',
      cause: new Error(CANARY),
      message: CANARY,
      headers: { authorization: `Bearer ${CANARY}` },
      response: { body: CANARY },
    } as unknown as ProviderErrorInit;
    const error = new ProviderError(hostile);
    expect(error.cause).toBeUndefined();
    expect(Object.hasOwn(error, 'cause')).toBe(false);
    expect(error.message).toBe(MESSAGE.rate_limit);
    expect(JSON.stringify(error)).not.toContain(CANARY);
    expect(error.stack ?? '').not.toContain(CANARY);
    expect(Object.keys(error)).not.toContain('headers');
    expect(Object.keys(error)).not.toContain('response');
  });

  it.each(KINDS)('%s: the message is exactly the fixed template', (kind) => {
    expect(new ProviderError({ kind, provider: 'fake' }).message).toBe(MESSAGE[kind]);
  });

  it('serialises exactly kind, retryable, provider, message and the two optional numbers', () => {
    const bare = new ProviderError({ kind: 'auth', provider: 'fake' });
    expect(Object.keys(bare.toJSON()).sort()).toEqual(['kind', 'message', 'provider', 'retryable']);
    const full = new ProviderError({
      kind: 'rate_limit',
      provider: 'fake',
      httpStatus: 429,
      retryAfterMs: 1500,
    });
    expect(JSON.parse(JSON.stringify(full))).toEqual({
      kind: 'rate_limit',
      retryable: true,
      provider: 'fake',
      message: 'provider rate limit reached',
      httpStatus: 429,
      retryAfterMs: 1500,
    });
  });

  it('accepts httpStatus 100 and 599, rejects 99, 600 and 429.5', () => {
    expect(
      new ProviderError({ kind: 'unknown', provider: 'fake', httpStatus: 100 }).httpStatus,
    ).toBe(100);
    expect(
      new ProviderError({ kind: 'unknown', provider: 'fake', httpStatus: 599 }).httpStatus,
    ).toBe(599);
    for (const httpStatus of [99, 600, 429.5, Number.NaN]) {
      expect(() => new ProviderError({ kind: 'unknown', provider: 'fake', httpStatus })).toThrow(
        RangeError,
      );
    }
  });

  it('rejects a negative or fractional retryAfterMs, a bad provider id and an unknown kind', () => {
    for (const retryAfterMs of [-1, 1.5, Number.POSITIVE_INFINITY]) {
      expect(
        () => new ProviderError({ kind: 'rate_limit', provider: 'fake', retryAfterMs }),
      ).toThrow(RangeError);
    }
    expect(() => new ProviderError({ kind: 'unknown', provider: 'Bad Provider' })).toThrow(
      RangeError,
    );
    expect(
      () => new ProviderError({ kind: 'nope' as ProviderErrorKind, provider: 'fake' }),
    ).toThrow(RangeError);
  });

  it('the validation error never echoes the offending value', () => {
    try {
      new ProviderError({ kind: 'unknown', provider: `${CANARY} bad` });
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(RangeError);
      expect((error as Error).message).not.toContain(CANARY);
    }
  });
});

describe('E4 CacheMissError is loud, typed and not a ProviderError', () => {
  const init = {
    keyVersion: 'v1',
    recordingId: 'rec-1',
    requestHash: `v1-${'a'.repeat(64)}`,
    sampleIndex: 3,
    provider: 'fake',
    model: 'fake-model-1',
  };

  it('is not a ProviderError, so generic retry handling cannot swallow it', () => {
    const error = new CacheMissError(init);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ProviderError);
    expect(error.name).toBe('CacheMissError');
  });

  it('carries the key and nothing else, in a fixed message', () => {
    const error = new CacheMissError(init);
    expect(Object.keys(error).sort()).toEqual([
      'keyVersion',
      'model',
      'provider',
      'recordingId',
      'requestHash',
      'sampleIndex',
    ]);
    expect(error.message).toBe(
      `no recording for sample 3 of request v1-${'a'.repeat(64)} in recording rec-1`,
    );
    expect(error.cause).toBeUndefined();
  });
});

describe('E5 the other typed errors carry no values', () => {
  it('InvalidRecordingKeyError names the field only', () => {
    const error = new InvalidRecordingKeyError('recordingId');
    expect(error.field).toBe('recordingId');
    expect(error.message).toBe('invalid recording key: recordingId');
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it('RecordingIntegrityError names the reason only', () => {
    const error = new RecordingIntegrityError('hash_mismatch');
    expect(error.reason).toBe('hash_mismatch');
    expect(error.message).toBe('recording failed its integrity check: hash_mismatch');
    expect(error).not.toBeInstanceOf(ProviderError);
  });

  it('RequestValidationError carries path and code, and a fixed message', () => {
    const issues = [
      { path: 'params.seed', code: 'invalid_type' },
      { path: 'messages.0', code: 'unrecognized_keys' },
    ];
    const error = new RequestValidationError(issues);
    expect(error.issues).toEqual(issues);
    expect(error.message).toBe('provider request failed validation: 2 issue(s)');
    expect(error).not.toBeInstanceOf(ProviderError);
  });
});
