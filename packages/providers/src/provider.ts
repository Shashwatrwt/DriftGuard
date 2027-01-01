import type { ProviderCall, ProviderResponse } from './response.js';
import type { CallContext, ProviderRequest } from './request.js';

/**
 * What a model adapter implements (the live one arrives in M3b-2; `createFakeProvider` is the test one). It gets a
 * request that has already passed the strict schema and returns the model's response or throws a `ProviderError`.
 * It returns a bare response: latency, origin and the cache key are added by the mode wrappers, so an adapter can
 * never put timing data inside the response it returns.
 */
export interface ProviderAdapter {
  /** Adapter family, `[a-z0-9-]{1,64}`. Also the `provider` of every `ProviderError` it throws. */
  readonly id: string;
  complete(request: ProviderRequest, ctx: CallContext): Promise<ProviderResponse>;
}

/**
 * What callers (the runner, the judge) use: one of the three modes behind `createProvider`. Accepts untrusted
 * input and validates it; returns the response together with facts about the call.
 */
export interface Provider {
  complete(request: unknown, ctx: CallContext): Promise<ProviderCall>;
}
