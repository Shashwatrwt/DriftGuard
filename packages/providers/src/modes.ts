import { systemClock } from './clock.js';
import type { Clock } from './clock.js';
import { CacheMissError, ProviderError } from './errors.js';
import type { Provider, ProviderAdapter } from './provider.js';
import { REQUEST_KEY_VERSION, requestHash, withoutUndefined } from './request-hash.js';
import { parseProviderRequest, providerIdSchema } from './request.js';
import type { CallContext, ProviderRequest } from './request.js';
import { parseProviderResponse } from './response.js';
import type { ProviderCall, ProviderResponse } from './response.js';
import { assertRecordingId, assertSampleIndex } from './store/keys.js';
import type { OrgRecordingStore, RecordedEntry } from './store/types.js';

/** Calls the inner adapter and nothing else. No store. */
export interface LiveConfig {
  mode: 'live';
  inner: ProviderAdapter;
  clock?: Clock;
}

/**
 * Returns a recorded entry if there is one (a re-executed attempt gets the recorded bytes); otherwise calls
 * `inner` and records a SUCCESS. An error propagates and nothing is stored.
 */
export interface RecordConfig {
  mode: 'record';
  inner: ProviderAdapter;
  /** Already bound to one org: this wrapper cannot name another. */
  store: OrgRecordingStore;
  recordingId: string;
  clock?: Clock;
}

/** Has NO `inner`: a miss is a `CacheMissError`, never a live call. */
export interface ReplayConfig {
  mode: 'replay';
  store: OrgRecordingStore;
  recordingId: string;
  clock?: Clock;
}

export type ProviderConfig = LiveConfig | RecordConfig | ReplayConfig;

async function timed<T>(clock: Clock, work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = clock.monotonicMs();
  const value = await work();
  return { value, ms: Math.max(0, Math.round(clock.monotonicMs() - start)) };
}

function assertInner(inner: ProviderAdapter): void {
  if (
    typeof inner !== 'object' ||
    typeof inner.complete !== 'function' ||
    !providerIdSchema.safeParse(inner.id).success
  ) {
    throw new TypeError('invalid inner provider');
  }
}

/**
 * Validates the request and the context BEFORE anything else: an invalid call never reaches the inner provider or
 * the store. `fresh()` returns an independent deep copy each time, so an adapter that mutates what it is handed
 * cannot change what is later stored, and a stored request can never alias the caller's object.
 */
function prepare(
  request: unknown,
  ctx: CallContext,
): { parsed: ProviderRequest; hash: string; fresh: () => ProviderRequest } {
  const parsed = parseProviderRequest(request);
  assertSampleIndex(ctx.sampleIndex);
  return {
    parsed,
    hash: requestHash(parsed),
    fresh: () => withoutUndefined(parsed) as ProviderRequest,
  };
}

/**
 * Calls the adapter. A `ProviderError` passes through unchanged. ANYTHING else it throws, and any response that
 * fails the strict response schema, becomes `ProviderError('unknown')`: the raw error (its message, stack, cause
 * and response) is dropped here and never read, so provider text cannot travel on.
 */
async function callInner(
  inner: ProviderAdapter,
  request: ProviderRequest,
  ctx: CallContext,
): Promise<ProviderResponse> {
  let raw: unknown;
  try {
    raw = await inner.complete(request, ctx);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError({ kind: 'unknown', provider: inner.id });
  }
  const parsed = parseProviderResponse(raw);
  if (!parsed.ok) throw new ProviderError({ kind: 'unknown', provider: inner.id });
  return withoutUndefined(parsed.value) as ProviderResponse;
}

function recordedCall(entry: RecordedEntry, hash: string, latencyMs: number): ProviderCall {
  return {
    response: entry.response,
    meta: {
      origin: 'recorded',
      requestHash: hash,
      latencyMs,
      recordedLatencyMs: entry.meta.latencyMs,
    },
  };
}

/**
 * The three modes (docs/adr/0020). There is deliberately no "record if missing" mode: in CI a miss must be a
 * loud failure, not a silent live call that needs a key, costs money and is not deterministic.
 */
export function createProvider(config: ProviderConfig): Provider {
  const clock = config.clock ?? systemClock;
  switch (config.mode) {
    case 'live': {
      const { inner } = config;
      assertInner(inner);
      return {
        async complete(request, ctx) {
          const { hash, fresh } = prepare(request, ctx);
          const called = await timed(clock, () => callInner(inner, fresh(), ctx));
          return {
            response: called.value,
            meta: { origin: 'live', requestHash: hash, latencyMs: called.ms },
          };
        },
      };
    }
    case 'record': {
      const { inner, store, recordingId } = config;
      assertInner(inner);
      assertRecordingId(recordingId);
      return {
        async complete(request, ctx) {
          const { hash, fresh } = prepare(request, ctx);
          const key = { recordingId, requestHash: hash, sampleIndex: ctx.sampleIndex };
          // An existing entry wins, so a re-executed attempt (at-least-once delivery) returns the recorded bytes.
          const looked = await timed(clock, () => store.get(key));
          if (looked.value !== null) return recordedCall(looked.value, hash, looked.ms);
          const called = await timed(clock, () => callInner(inner, fresh(), ctx));
          const put = await store.putIfAbsent({
            ...key,
            request: fresh(),
            response: called.value,
            meta: { recordedAt: clock.nowIso(), latencyMs: called.ms, adapter: inner.id },
          });
          // If a concurrent recorder won, everyone returns the winner's bytes: one stored value, one answer.
          if (!put.stored) return recordedCall(put.entry, hash, called.ms);
          return {
            response: put.entry.response,
            meta: { origin: 'live', requestHash: hash, latencyMs: called.ms },
          };
        },
      };
    }
    case 'replay': {
      if (Object.hasOwn(config, 'inner'))
        throw new TypeError('replay mode takes no inner provider');
      const { store, recordingId } = config;
      assertRecordingId(recordingId);
      return {
        async complete(request, ctx) {
          const { parsed, hash } = prepare(request, ctx);
          const key = { recordingId, requestHash: hash, sampleIndex: ctx.sampleIndex };
          const looked = await timed(clock, () => store.get(key));
          if (looked.value === null) {
            throw new CacheMissError({
              keyVersion: REQUEST_KEY_VERSION,
              recordingId,
              requestHash: hash,
              sampleIndex: ctx.sampleIndex,
              provider: parsed.provider,
              model: parsed.model,
            });
          }
          return recordedCall(looked.value, hash, looked.ms);
        },
      };
    }
    default:
      throw new TypeError('unknown provider mode');
  }
}
