import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import { CANARY, minimalRequest } from '../../test-support/fixtures.js';
import { ProviderError } from '../errors.js';
import type { ProviderErrorKind } from '../errors.js';
import type { CallContext, ProviderRequest } from '../request.js';
import type { ProviderResponse } from '../response.js';
import { createFakeProvider } from './fake-provider.js';

// Literal oracle (the requirement, written by hand): which kinds a retry loop may retry.
const RETRYABLE: Record<ProviderErrorKind, boolean> = {
  timeout: true,
  rate_limit: true,
  unavailable: true,
  auth: false,
  invalid_request: false,
  content_filter: false,
  unknown: false,
};
const KINDS = Object.keys(RETRYABLE) as ProviderErrorKind[];

// Golden fixture 1 (`minimalRequest`): its key is `v1-` + the sha256sum digest in docs/results/m3b1-golden-oracle.txt,
// and its canonical document is 168 bytes (wc -c), so the default fake usage is ceil(168 / 4) = 42 input tokens.
const MINIMAL_KEY = 'v1-81f82078854e7d457557086de478314816d3ddafec835a62d4dbde3b49da9ccf';

const ctx = (sampleIndex = 0): CallContext => ({ sampleIndex });

function scripted(text: string): ProviderResponse {
  return {
    text,
    toolCalls: [],
    finishReason: 'stop',
    usage: { inputTokens: 1, outputTokens: 1 },
    resolvedModel: null,
  };
}

async function failureOf(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }
  return expect.unreachable('expected the call to fail');
}

describe('P1 deterministic default responses', () => {
  it('two fresh instances answer identically, with the documented literal text, usage and model', async () => {
    const a = await createFakeProvider().complete(minimalRequest(), ctx(0));
    const b = await createFakeProvider().complete(minimalRequest(), ctx(0));
    expect(a).toEqual(b);
    expect(a).toEqual({
      text: 'fake:81f82078854e7d45:0',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 42, outputTokens: 23 },
      resolvedModel: 'fake-model-1',
    });
  });

  it('a different request gives a different text', async () => {
    const fake = createFakeProvider();
    const other = { ...minimalRequest(), model: 'fake-model-2' };
    expect((await fake.complete(other, ctx(0))).text).not.toBe(
      (await fake.complete(minimalRequest(), ctx(0))).text,
    );
  });
});

describe('P2 samples are distinct (so replay degeneracy is visible, M1 spec section 11)', () => {
  it('five sample indexes give five different texts; the same index twice gives the same text', async () => {
    const fake = createFakeProvider();
    const texts: string[] = [];
    for (let i = 0; i < 5; i++) texts.push((await fake.complete(minimalRequest(), ctx(i))).text);
    expect(new Set(texts).size).toBe(5);
    expect(texts[3]).toBe('fake:81f82078854e7d45:3');
    expect((await fake.complete(minimalRequest(), ctx(3))).text).toBe(texts[3]);
  });
});

describe('P3 scripted responses', () => {
  it('a queue is consumed in order, then the default applies', async () => {
    const fake = createFakeProvider().enqueue(scripted('one'), scripted('two'));
    expect((await fake.complete(minimalRequest(), ctx())).text).toBe('one');
    expect((await fake.complete(minimalRequest(), ctx())).text).toBe('two');
    expect((await fake.complete(minimalRequest(), ctx())).text).toBe('fake:81f82078854e7d45:0');
  });

  it('a rule answers what matches, and a queued response wins over a rule', async () => {
    const fake = createFakeProvider().when(
      (request) => request.model === 'fake-model-2',
      scripted('from the rule'),
    );
    const other = { ...minimalRequest(), model: 'fake-model-2' };
    expect((await fake.complete(other, ctx())).text).toBe('from the rule');
    expect((await fake.complete(minimalRequest(), ctx())).text).toBe('fake:81f82078854e7d45:0');
    fake.enqueue(scripted('queued'));
    expect((await fake.complete(other, ctx())).text).toBe('queued');
    expect((await fake.complete(other, ctx())).text).toBe('from the rule');
  });

  it('a responder function sees the request and the sample index (a tool loop: call a tool, then answer)', async () => {
    const toolCall: ProviderResponse = {
      text: '',
      toolCalls: [{ id: 'call_1', name: 'get_weather', arguments: { city: 'Oslo' } }],
      finishReason: 'tool_calls',
      usage: { inputTokens: 1, outputTokens: 1 },
      resolvedModel: null,
    };
    const fake = createFakeProvider().when(
      () => true,
      (request: ProviderRequest, context: CallContext) =>
        request.messages.some((message) => message.role === 'tool')
          ? scripted(`answer for sample ${String(context.sampleIndex)}`)
          : toolCall,
    );
    const first = await fake.complete(minimalRequest(), ctx(2));
    expect(first.toolCalls).toEqual(toolCall.toolCalls);
    const second = await fake.complete(
      {
        ...minimalRequest(),
        messages: [
          ...minimalRequest().messages,
          {
            role: 'tool',
            content: [{ type: 'tool_result', toolCallId: 'call_1', content: { t: 4 } }],
          },
        ],
      },
      ctx(2),
    );
    expect(second.text).toBe('answer for sample 2');
  });

  it('returned objects are copies: mutating one changes neither the script nor a later answer', async () => {
    const script = scripted('stable');
    const fake = createFakeProvider().enqueue(script, script);
    const first = await fake.complete(minimalRequest(), ctx());
    first.text = 'mutated';
    first.toolCalls.push({ id: 'x', name: 'y', arguments: null });
    expect(script).toEqual(scripted('stable'));
    expect(await fake.complete(minimalRequest(), ctx())).toEqual(scripted('stable'));
  });

  it('a queued response that is not a valid ProviderResponse is refused at once, without echoing values', () => {
    const fake = createFakeProvider();
    const leaky = {
      ...scripted('x'),
      headers: { authorization: CANARY },
    } as unknown as ProviderResponse;
    try {
      fake.enqueue(leaky);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).not.toContain(CANARY);
    }
  });
});

describe('P4 failure injection: every error class', () => {
  it.each(KINDS)(
    '%s is thrown as a ProviderError with the oracle retryable value',
    async (kind) => {
      const fake = createFakeProvider().failWith(kind, { httpStatus: 503, retryAfterMs: 250 });
      const error = await failureOf(fake.complete(minimalRequest(), ctx()));
      expect(error.kind).toBe(kind);
      expect(error.retryable).toBe(RETRYABLE[kind]);
      expect(error.provider).toBe('fake');
      expect(error.httpStatus).toBe(503);
      expect(error.retryAfterMs).toBe(250);
    },
  );

  it('uses the adapter id it was given as the error provider', async () => {
    const fake = createFakeProvider({ id: 'other-vendor' }).failWith('timeout');
    expect((await failureOf(fake.complete(minimalRequest(), ctx()))).provider).toBe('other-vendor');
  });
});

describe('P5 times and ordering of injected failures', () => {
  it('times: 2 fails the next two calls and then succeeds', async () => {
    const fake = createFakeProvider().failWith('timeout', { times: 2 });
    await failureOf(fake.complete(minimalRequest(), ctx()));
    await failureOf(fake.complete(minimalRequest(), ctx()));
    expect((await fake.complete(minimalRequest(), ctx())).text).toBe('fake:81f82078854e7d45:0');
  });

  it('failures queue in order: one rate_limit, then one timeout, then success', async () => {
    const fake = createFakeProvider().failWith('rate_limit').failWith('timeout');
    expect((await failureOf(fake.complete(minimalRequest(), ctx()))).kind).toBe('rate_limit');
    expect((await failureOf(fake.complete(minimalRequest(), ctx()))).kind).toBe('timeout');
    await expect(fake.complete(minimalRequest(), ctx())).resolves.toBeDefined();
  });

  it('times: Infinity keeps failing until reset', async () => {
    const fake = createFakeProvider().failWith('unavailable', { times: Infinity });
    for (let i = 0; i < 25; i++) await failureOf(fake.complete(minimalRequest(), ctx()));
    fake.reset();
    await expect(fake.complete(minimalRequest(), ctx())).resolves.toBeDefined();
  });

  it('refuses bad arguments when they are registered', () => {
    const fake = createFakeProvider();
    for (const times of [0, -1, 1.5, Number.NaN]) {
      expect(() => fake.failWith('timeout', { times })).toThrow(RangeError);
    }
    expect(() => fake.failWith('nope' as ProviderErrorKind)).toThrow(RangeError);
    expect(() => fake.failWith('unknown', { httpStatus: 99 })).toThrow(RangeError);
    expect(() => fake.failWith('rate_limit', { retryAfterMs: -5 })).toThrow(RangeError);
  });
});

describe('P6 call log, credentials and request validation', () => {
  it('logs number, key, sample index and outcome for ok and failed calls, in order', async () => {
    const fake = createFakeProvider();
    await fake.complete(minimalRequest(), ctx(2));
    fake.failWith('rate_limit');
    await failureOf(fake.complete(minimalRequest(), ctx(2)));
    await fake.complete(minimalRequest(), ctx(4));
    expect(fake.calls).toEqual([
      { callNumber: 1, requestHash: MINIMAL_KEY, sampleIndex: 2, outcome: 'ok' },
      { callNumber: 2, requestHash: MINIMAL_KEY, sampleIndex: 2, outcome: 'rate_limit' },
      { callNumber: 3, requestHash: MINIMAL_KEY, sampleIndex: 4, outcome: 'ok' },
    ]);
  });

  it('a canary api key and header never appear in the log, the object, a response or an error', async () => {
    const fake = createFakeProvider({
      apiKey: CANARY,
      headers: { authorization: `Bearer ${CANARY}`, 'x-api-key': CANARY },
    });
    const ok = await fake.complete(minimalRequest(), ctx());
    fake.failWith('auth');
    const error = await failureOf(fake.complete(minimalRequest(), ctx()));
    const everything = [
      JSON.stringify(fake),
      JSON.stringify(fake.calls),
      JSON.stringify(ok),
      JSON.stringify(error),
      error.message,
      error.stack ?? '',
      inspect(fake, { depth: 8, showHidden: true }),
      Object.keys(fake).join(','),
    ].join('\n');
    expect(everything).not.toContain(CANARY);
  });

  it('an empty api key makes every call fail with a non-retryable auth error, and logs it', async () => {
    const fake = createFakeProvider({ apiKey: '' });
    for (let i = 0; i < 3; i++) {
      const error = await failureOf(fake.complete(minimalRequest(), ctx()));
      expect(error.kind).toBe('auth');
      expect(error.retryable).toBe(false);
    }
    expect(fake.calls.map((call) => call.outcome)).toEqual(['auth', 'auth', 'auth']);
  });

  it('an invalid request fails with invalid_request, is not logged and does not echo a planted value', async () => {
    const fake = createFakeProvider();
    const bad = { ...minimalRequest(), apiKey: CANARY } as unknown as ProviderRequest;
    const error = await failureOf(fake.complete(bad, ctx()));
    expect(error.kind).toBe('invalid_request');
    expect(JSON.stringify(error)).not.toContain(CANARY);
    expect(error.message).not.toContain(CANARY);
    expect(fake.calls).toHaveLength(0);
  });

  it('reset clears the log, the queue, the rules and the failures but keeps the credentials', async () => {
    const fake = createFakeProvider()
      .enqueue(scripted('queued'))
      .when(() => true, scripted('rule'))
      .failWith('timeout');
    await failureOf(fake.complete(minimalRequest(), ctx()));
    fake.reset();
    expect(fake.calls).toHaveLength(0);
    expect((await fake.complete(minimalRequest(), ctx())).text).toBe('fake:81f82078854e7d45:0');
    const noKey = createFakeProvider({ apiKey: '' });
    noKey.reset();
    expect((await failureOf(noKey.complete(minimalRequest(), ctx()))).kind).toBe('auth');
  });
});
