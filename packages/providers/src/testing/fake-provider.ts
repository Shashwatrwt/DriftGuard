import { ProviderError, RequestValidationError } from '../errors.js';
import type { ProviderErrorKind } from '../errors.js';
import type { ProviderAdapter } from '../provider.js';
import { canonicalRequestDocument, requestHash } from '../request-hash.js';
import { parseProviderRequest } from '../request.js';
import type { CallContext, ProviderRequest } from '../request.js';
import { parseProviderResponse } from '../response.js';
import type { ProviderResponse } from '../response.js';

/** A response, or a function that builds one from the request and the call context. */
export type FakeResponder =
  ProviderResponse | ((request: ProviderRequest, ctx: CallContext) => ProviderResponse);

export interface FakeProviderOptions {
  /** Adapter id, also the `provider` of the errors it throws. Default `fake`. */
  id?: string;
  /** Like a real adapter's constructor: an empty string makes every call fail with `auth`. Never stored on the object. */
  apiKey?: string;
  /** Accepted like a real adapter's constructor and never read: it exists so a test can plant a canary header. */
  headers?: Readonly<Record<string, string>>;
}

export interface FailureOptions {
  /** How many of the next calls fail: a positive integer, or `Infinity`. Default 1. */
  times?: number;
  httpStatus?: number;
  retryAfterMs?: number;
}

export interface FakeCallRecord {
  callNumber: number;
  requestHash: string;
  sampleIndex: number;
  outcome: 'ok' | ProviderErrorKind;
}

export interface FakeProvider extends ProviderAdapter {
  /** Every call so far, oldest first. Holds keys and outcomes only: no request, no response, no credential. */
  readonly calls: readonly FakeCallRecord[];
  /** Queue responses, consumed one per call in order, after any pending failures. */
  enqueue(...responders: FakeResponder[]): this;
  /** A rule: the first matching rule answers a call that has no queued response. */
  when(
    match: (request: ProviderRequest, ctx: CallContext) => boolean,
    respond: FakeResponder,
  ): this;
  /** The next `times` calls fail with this kind. Several `failWith` calls queue in order. */
  failWith(kind: ProviderErrorKind, options?: FailureOptions): this;
  /** Clears the log, the queue, the rules and the pending failures. */
  reset(): void;
}

interface PendingFailure {
  kind: ProviderErrorKind;
  remaining: number;
  httpStatus: number | undefined;
  retryAfterMs: number | undefined;
}

interface Rule {
  match: (request: ProviderRequest, ctx: CallContext) => boolean;
  respond: FakeResponder;
}

const DEFAULT_ID = 'fake';
const DEFAULT_KEY = 'fake-test-key';

/** A scripted response must be a valid `ProviderResponse`; a copy is kept so the caller's object is never shared. */
function validResponse(input: unknown): ProviderResponse {
  const parsed = parseProviderResponse(input);
  // Fixed message: the offending value may be a planted secret.
  if (!parsed.ok) throw new TypeError('fake provider: invalid scripted response');
  return structuredClone(parsed.value);
}

/**
 * A deterministic stand-in for a model, for every test (CLAUDE.md: CI never hits a live LLM). No timers, no
 * network, no clock, no randomness: the default answer is a function of the request key and the sample index, so
 * each repeat differs and a replay of a recording is visibly distinct per sample. Failures of every error class
 * can be injected, so M3d can test "fail n times, then succeed".
 */
export function createFakeProvider(options: FakeProviderOptions = {}): FakeProvider {
  const { id = DEFAULT_ID, apiKey = DEFAULT_KEY } = options;
  // Fail at construction, not at the first error, if the id cannot be a ProviderError provider.
  new ProviderError({ kind: 'unknown', provider: id });

  const log: FakeCallRecord[] = [];
  const queue: FakeResponder[] = [];
  const rules: Rule[] = [];
  const failures: PendingFailure[] = [];

  function materialize(
    responder: FakeResponder,
    request: ProviderRequest,
    ctx: CallContext,
  ): ProviderResponse {
    return validResponse(typeof responder === 'function' ? responder(request, ctx) : responder);
  }

  function run(input: unknown, ctx: CallContext): ProviderResponse {
    let request: ProviderRequest;
    try {
      request = parseProviderRequest(input);
    } catch (error) {
      if (error instanceof RequestValidationError) {
        // Not logged: an invalid request has no key. The issues are dropped (they describe the caller's input).
        throw new ProviderError({ kind: 'invalid_request', provider: id });
      }
      throw error;
    }
    const key = requestHash(request);
    const callNumber = log.length + 1;
    const record = (outcome: FakeCallRecord['outcome']): void => {
      log.push({ callNumber, requestHash: key, sampleIndex: ctx.sampleIndex, outcome });
    };

    if (apiKey === '') {
      record('auth');
      throw new ProviderError({ kind: 'auth', provider: id });
    }
    const pending = failures[0];
    if (pending !== undefined) {
      pending.remaining -= 1;
      if (pending.remaining <= 0) failures.shift();
      record(pending.kind);
      throw new ProviderError({
        kind: pending.kind,
        provider: id,
        httpStatus: pending.httpStatus,
        retryAfterMs: pending.retryAfterMs,
      });
    }

    const queued = queue.shift();
    const responder = queued ?? rules.find((rule) => rule.match(request, ctx))?.respond;
    const response =
      responder === undefined
        ? defaultResponse(request, key, ctx)
        : materialize(responder, request, ctx);
    record('ok');
    return response;
  }

  const fake: FakeProvider = {
    id,
    get calls(): readonly FakeCallRecord[] {
      return log.map((entry) => ({ ...entry }));
    },
    complete(request, ctx) {
      try {
        return Promise.resolve(run(request, ctx));
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error('fake provider failed'));
      }
    },
    enqueue(...responders) {
      const checked = responders.map((responder) =>
        typeof responder === 'function' ? responder : validResponse(responder),
      );
      queue.push(...checked);
      return fake;
    },
    when(match, respond) {
      rules.push({
        match,
        respond: typeof respond === 'function' ? respond : validResponse(respond),
      });
      return fake;
    },
    failWith(kind, failure = {}) {
      const times = failure.times ?? 1;
      if (!(times === Infinity || (Number.isInteger(times) && times >= 1))) {
        throw new RangeError('fake provider: times must be a positive integer or Infinity');
      }
      // Builds the error once now, so a bad kind, status or retry hint fails when registered, not mid-test.
      new ProviderError({
        kind,
        provider: id,
        httpStatus: failure.httpStatus,
        retryAfterMs: failure.retryAfterMs,
      });
      failures.push({
        kind,
        remaining: times,
        httpStatus: failure.httpStatus,
        retryAfterMs: failure.retryAfterMs,
      });
      return fake;
    },
    reset() {
      log.length = 0;
      queue.length = 0;
      rules.length = 0;
      failures.length = 0;
    },
  };
  return fake;
}

function defaultResponse(
  request: ProviderRequest,
  key: string,
  ctx: CallContext,
): ProviderResponse {
  // `key` is `v1-<hex>`: characters 3..18 are the first 16 hex digits.
  const text = `fake:${key.slice(3, 19)}:${String(ctx.sampleIndex)}`;
  return {
    text,
    toolCalls: [],
    finishReason: 'stop',
    usage: {
      inputTokens: Math.ceil(canonicalRequestDocument(request).length / 4),
      outputTokens: text.length,
    },
    resolvedModel: request.model,
  };
}
