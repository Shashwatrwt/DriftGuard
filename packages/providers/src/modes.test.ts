import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { CANARY, minimalRequest, toolLoopRequests } from '../test-support/fixtures.js';
import {
  ORG_A,
  ORG_B,
  expectPrototypesIntact,
  hasOwnProtoKey,
  keyOf,
  protoArgs,
  protoRequest,
  protoResponse,
  sampleResponse,
} from '../test-support/store-contract.js';
import type { Clock } from './clock.js';
import {
  CacheMissError,
  InvalidRecordingKeyError,
  PROVIDER_ERROR_KINDS,
  ProviderError,
  RecordingIntegrityError,
  RequestValidationError,
  canonicalResponseString,
  requestHash,
} from './index.js';
import type { ProviderAdapter, ProviderCall, ProviderRequest, ProviderResponse } from './index.js';
import { createProvider } from './modes.js';
import { createFileRecordingStore } from './store/file.js';
import { createInspectableMemoryRecordingStore } from './store/memory.js';
import type { OrgRecordingStore } from './store/types.js';
import { createFakeProvider } from './testing/fake-provider.js';

const RECORDING = 'rec-1';
const CTX = { sampleIndex: 0 };

/** Each timed region reads the clock twice, so a call "takes" exactly `step` ms. */
function steppedClock(step: number): Clock {
  let t = 1000;
  return {
    nowIso: () => '2027-01-01T00:00:00.000Z',
    monotonicMs: () => {
      t += step;
      return t;
    },
  };
}

function promptRequest(text: string): ProviderRequest {
  return { ...minimalRequest(), messages: [{ role: 'user', content: [{ type: 'text', text }] }] };
}

function bytes(call: ProviderCall): string {
  return canonicalResponseString(call.response);
}

/** Hand-written canonical form of `GREETING` (keys sorted, no whitespace). Never derived from the code under test. */
const GREETING: ProviderResponse = {
  text: 'Hello, world',
  toolCalls: [],
  finishReason: 'stop',
  usage: { inputTokens: 3, outputTokens: 12 },
  resolvedModel: 'fake-model-1',
};
const GREETING_CANONICAL =
  '{"finishReason":"stop","resolvedModel":"fake-model-1","text":"Hello, world","toolCalls":[],"usage":{"inputTokens":3,"outputTokens":12}}';

const RETRYABLE: Record<(typeof PROVIDER_ERROR_KINDS)[number], boolean> = {
  timeout: true,
  rate_limit: true,
  unavailable: true,
  auth: false,
  invalid_request: false,
  content_filter: false,
  unknown: false,
};

function capturingAdapter(seen: unknown[], response: ProviderResponse): ProviderAdapter {
  return {
    id: 'capture',
    complete: (request) => {
      seen.push(request);
      return Promise.resolve(response);
    },
  };
}

function throwingAdapter(error: Error): ProviderAdapter {
  return { id: 'raw', complete: () => Promise.reject(error) };
}

const madeDirs: string[] = [];
afterAll(async () => {
  await Promise.all(madeDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fileOrg(
  orgId: string,
  root?: string,
): Promise<{ org: OrgRecordingStore; root: string }> {
  const dir = root ?? join(await mkdtemp(join(tmpdir(), 'dg-modes-')), 'store');
  if (root === undefined) madeDirs.push(join(dir, '..'));
  return { org: createFileRecordingStore({ root: dir }).forOrg(orgId), root: dir };
}

describe('modes', () => {
  it('M1: live calls the inner once, returns its bytes and stores nothing', async () => {
    const fake = createFakeProvider().enqueue(GREETING);
    const provider = createProvider({ mode: 'live', inner: fake, clock: steppedClock(7) });
    const call = await provider.complete(minimalRequest(), CTX);
    expect(fake.calls).toHaveLength(1);
    expect(bytes(call)).toBe(GREETING_CANONICAL);
    expect(call.meta).toEqual({
      origin: 'live',
      requestHash: requestHash(minimalRequest()),
      latencyMs: 7,
    });
  });

  it('M2: record stores the inner response and returns the same bytes', async () => {
    const store = createInspectableMemoryRecordingStore();
    const org = store.forOrg(ORG_A);
    const fake = createFakeProvider().enqueue(GREETING);
    const provider = createProvider({
      mode: 'record',
      inner: fake,
      store: org,
      recordingId: RECORDING,
      clock: steppedClock(7),
    });
    const call = await provider.complete(minimalRequest(), CTX);
    expect(bytes(call)).toBe(GREETING_CANONICAL);
    expect(call.meta.origin).toBe('live');
    const entry = await org.get({
      recordingId: RECORDING,
      requestHash: requestHash(minimalRequest()),
      sampleIndex: 0,
    });
    expect(entry?.response).toEqual(GREETING);
    expect(entry?.meta).toEqual({
      recordedAt: '2027-01-01T00:00:00.000Z',
      latencyMs: 7,
      adapter: 'fake',
    });
    expect(store.count()).toBe(1);
  });

  it('M3: recording the same key again returns the recorded bytes without calling the inner', async () => {
    const org = createInspectableMemoryRecordingStore().forOrg(ORG_A);
    const fake = createFakeProvider().enqueue(
      GREETING,
      sampleResponse('a second, different answer'),
    );
    const provider = createProvider({
      mode: 'record',
      inner: fake,
      store: org,
      recordingId: RECORDING,
    });
    const first = await provider.complete(minimalRequest(), CTX);
    const second = await provider.complete(minimalRequest(), CTX);
    expect(fake.calls).toHaveLength(1);
    expect(bytes(second)).toBe(bytes(first));
    expect(second.meta.origin).toBe('recorded');
  });

  it.each(['memory', 'file'] as const)(
    'M4: ten concurrent recorders with different answers all return the one stored value (%s)',
    async (kind) => {
      const org =
        kind === 'memory'
          ? createInspectableMemoryRecordingStore().forOrg(ORG_A)
          : (await fileOrg(ORG_A)).org;
      const texts = Array.from({ length: 10 }, (_unused, i) => `answer ${String(i)}`);
      const fake = createFakeProvider().enqueue(...texts.map((text) => sampleResponse(text)));
      const provider = createProvider({
        mode: 'record',
        inner: fake,
        store: org,
        recordingId: RECORDING,
      });
      const calls = await Promise.all(texts.map(() => provider.complete(minimalRequest(), CTX)));
      const stored = await org.get({
        recordingId: RECORDING,
        requestHash: requestHash(minimalRequest()),
        sampleIndex: 0,
      });
      expect(stored).not.toBeNull();
      expect(new Set(calls.map((call) => call.response.text)).size).toBe(1);
      for (const call of calls) expect(call.response).toEqual(stored?.response);
      expect(calls.filter((call) => call.meta.origin === 'live')).toHaveLength(1);
    },
  );

  describe('M5: an inner failure propagates and records nothing', () => {
    it.each(PROVIDER_ERROR_KINDS)(
      '%s is rethrown unchanged and the store stays empty',
      async (kind) => {
        const store = createInspectableMemoryRecordingStore();
        const fake = createFakeProvider().failWith(kind, { httpStatus: 503 });
        const provider = createProvider({
          mode: 'record',
          inner: fake,
          store: store.forOrg(ORG_A),
          recordingId: RECORDING,
        });
        const error = await provider.complete(minimalRequest(), CTX).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ProviderError);
        expect((error as ProviderError).kind).toBe(kind);
        expect((error as ProviderError).retryable).toBe(RETRYABLE[kind]);
        expect((error as ProviderError).httpStatus).toBe(503);
        expect(store.count()).toBe(0);
      },
    );

    it('a raw error from the inner becomes ProviderError(unknown) and its message is dropped', async () => {
      const store = createInspectableMemoryRecordingStore();
      const provider = createProvider({
        mode: 'record',
        inner: throwingAdapter(new Error(`upstream said ${CANARY}`)),
        store: store.forOrg(ORG_A),
        recordingId: RECORDING,
      });
      const error = await provider.complete(minimalRequest(), CTX).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).kind).toBe('unknown');
      expect((error as ProviderError).provider).toBe('raw');
      expect((error as ProviderError).message).not.toContain(CANARY);
      expect(store.count()).toBe(0);
    });

    it('an inner response that fails the response schema becomes ProviderError(unknown)', async () => {
      const store = createInspectableMemoryRecordingStore();
      const leaky = {
        ...GREETING,
        headers: { authorization: CANARY },
      } as unknown as ProviderResponse;
      const provider = createProvider({
        mode: 'record',
        inner: capturingAdapter([], leaky),
        store: store.forOrg(ORG_A),
        recordingId: RECORDING,
      });
      const error = await provider.complete(minimalRequest(), CTX).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).kind).toBe('unknown');
      expect(store.count()).toBe(0);
    });
  });

  it('M6: replay returns the recorded bytes and the inner is not called again', async () => {
    const store = createInspectableMemoryRecordingStore();
    const fake = createFakeProvider().enqueue(GREETING);
    await createProvider({
      mode: 'record',
      inner: fake,
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    }).complete(minimalRequest(), CTX);
    const replay = createProvider({
      mode: 'replay',
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    });
    const call = await replay.complete(minimalRequest(), CTX);
    expect(bytes(call)).toBe(GREETING_CANONICAL);
    expect(call.meta.origin).toBe('recorded');
    expect(fake.calls).toHaveLength(1);
  });

  it('M7a: a replay miss is a CacheMissError that names the key and not the prompt', async () => {
    const replay = createProvider({
      mode: 'replay',
      store: createInspectableMemoryRecordingStore().forOrg(ORG_A),
      recordingId: RECORDING,
    });
    const request = promptRequest('SECRET-PROMPT-TEXT');
    const error = await replay.complete(request, { sampleIndex: 3 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CacheMissError);
    expect(error).not.toBeInstanceOf(ProviderError);
    const miss = error as CacheMissError;
    expect(miss.keyVersion).toBe('v1');
    expect(miss.recordingId).toBe(RECORDING);
    expect(miss.requestHash).toBe(requestHash(request));
    expect(miss.sampleIndex).toBe(3);
    expect(miss.provider).toBe('fake');
    expect(miss.model).toBe('fake-model-1');
    expect(miss.message).not.toContain('SECRET-PROMPT-TEXT');
  });

  it('M7b: a replay config that smuggles in an inner provider is refused at construction, inner untouched', () => {
    const fake = createFakeProvider();
    const hostile = {
      mode: 'replay',
      inner: fake,
      store: createInspectableMemoryRecordingStore().forOrg(ORG_A),
      recordingId: RECORDING,
    };
    expect(() => createProvider(hostile as never)).toThrow(TypeError);
    expect(fake.calls).toHaveLength(0);
  });

  it('M8a: a different sampleIndex misses', async () => {
    const store = createInspectableMemoryRecordingStore();
    const fake = createFakeProvider();
    await createProvider({
      mode: 'record',
      inner: fake,
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    }).complete(minimalRequest(), { sampleIndex: 0 });
    const replay = createProvider({
      mode: 'replay',
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    });
    await expect(replay.complete(minimalRequest(), { sampleIndex: 1 })).rejects.toBeInstanceOf(
      CacheMissError,
    );
  });

  it('M8b: a different recording set misses even for the same request and sample', async () => {
    const store = createInspectableMemoryRecordingStore();
    await createProvider({
      mode: 'record',
      inner: createFakeProvider(),
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    }).complete(minimalRequest(), CTX);
    const replay = createProvider({
      mode: 'replay',
      store: store.forOrg(ORG_A),
      recordingId: 'rec-2',
    });
    await expect(replay.complete(minimalRequest(), CTX)).rejects.toBeInstanceOf(CacheMissError);
  });

  it('M9: five recorded repeats replay as five distinct responses (M1 spec section 11)', async () => {
    const store = createInspectableMemoryRecordingStore();
    const record = createProvider({
      mode: 'record',
      inner: createFakeProvider(),
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    });
    const recorded: string[] = [];
    for (let sampleIndex = 0; sampleIndex < 5; sampleIndex++) {
      recorded.push(bytes(await record.complete(minimalRequest(), { sampleIndex })));
    }
    const replay = createProvider({
      mode: 'replay',
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    });
    const replayed: string[] = [];
    for (let sampleIndex = 0; sampleIndex < 5; sampleIndex++) {
      replayed.push(bytes(await replay.complete(minimalRequest(), { sampleIndex })));
    }
    expect(new Set(recorded).size).toBe(5);
    expect(replayed).toEqual(recorded);
  });

  it('M10a: one recording replays 200 times from memory, every time the recorded bytes and the literal', async () => {
    const store = createInspectableMemoryRecordingStore();
    await createProvider({
      mode: 'record',
      inner: createFakeProvider().enqueue(GREETING),
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    }).complete(minimalRequest(), CTX);
    const replay = createProvider({
      mode: 'replay',
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    });
    for (let i = 0; i < 200; i++) {
      expect(bytes(await replay.complete(minimalRequest(), CTX))).toBe(GREETING_CANONICAL);
    }
  });

  it('M10b: a fresh file-store instance replays 50 times, every time the recorded bytes and the literal', async () => {
    const recorded = await fileOrg(ORG_A);
    await createProvider({
      mode: 'record',
      inner: createFakeProvider().enqueue(GREETING),
      store: recorded.org,
      recordingId: RECORDING,
    }).complete(minimalRequest(), CTX);
    const fresh = await fileOrg(ORG_A, recorded.root);
    const replay = createProvider({ mode: 'replay', store: fresh.org, recordingId: RECORDING });
    for (let i = 0; i < 50; i++) {
      expect(bytes(await replay.complete(minimalRequest(), CTX))).toBe(GREETING_CANONICAL);
    }
  });

  it('M11: recorded in org A, replayed in org B is a miss', async () => {
    const store = createInspectableMemoryRecordingStore();
    await createProvider({
      mode: 'record',
      inner: createFakeProvider(),
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    }).complete(minimalRequest(), CTX);
    const replay = createProvider({
      mode: 'replay',
      store: store.forOrg(ORG_B),
      recordingId: RECORDING,
    });
    await expect(replay.complete(minimalRequest(), CTX)).rejects.toBeInstanceOf(CacheMissError);
  });

  it.each([['hybrid'], ['record-if-missing']])('M12a: the mode %s does not exist', (mode) => {
    const fake = createFakeProvider();
    const config = {
      mode,
      inner: fake,
      store: createInspectableMemoryRecordingStore().forOrg(ORG_A),
      recordingId: RECORDING,
    };
    expect(() => createProvider(config as never)).toThrow(TypeError);
    expect(fake.calls).toHaveLength(0);
  });

  it('M12b: an inner adapter whose id is not a valid provider id is refused at construction', () => {
    const bad: ProviderAdapter = { id: 'Bad Id', complete: () => Promise.resolve(GREETING) };
    expect(() => createProvider({ mode: 'live', inner: bad })).toThrow(TypeError);
  });

  it('M12c: a malformed recordingId is refused at construction', () => {
    const org = createInspectableMemoryRecordingStore().forOrg(ORG_A);
    const error = ((): unknown => {
      try {
        createProvider({ mode: 'replay', store: org, recordingId: '../x' });
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(InvalidRecordingKeyError);
    expect((error as InvalidRecordingKeyError).field).toBe('recordingId');
  });

  describe.each(['live', 'record', 'replay'] as const)(
    'M13: %s mode validates before anything else',
    (mode) => {
      function build(
        fake: ReturnType<typeof createFakeProvider>,
        store: ReturnType<typeof createInspectableMemoryRecordingStore>,
      ) {
        const org = store.forOrg(ORG_A);
        if (mode === 'live') return createProvider({ mode, inner: fake });
        if (mode === 'record')
          return createProvider({ mode, inner: fake, store: org, recordingId: RECORDING });
        return createProvider({ mode, store: org, recordingId: RECORDING });
      }

      it('an invalid request is a RequestValidationError; inner and store are untouched', async () => {
        const fake = createFakeProvider();
        const store = createInspectableMemoryRecordingStore();
        const invalid = { ...minimalRequest(), headers: { authorization: CANARY } };
        const error = await build(fake, store)
          .complete(invalid, CTX)
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(RequestValidationError);
        expect((error as Error).message).not.toContain(CANARY);
        expect(fake.calls).toHaveLength(0);
        expect(store.count()).toBe(0);
      });

      it('an invalid sampleIndex is an InvalidRecordingKeyError; inner and store are untouched', async () => {
        const fake = createFakeProvider();
        const store = createInspectableMemoryRecordingStore();
        const error = await build(fake, store)
          .complete(minimalRequest(), { sampleIndex: -1 })
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(InvalidRecordingKeyError);
        expect((error as InvalidRecordingKeyError).field).toBe('sampleIndex');
        expect(fake.calls).toHaveLength(0);
        expect(store.count()).toBe(0);
      });
    },
  );

  it('M14: a replay says where it came from and how long the ORIGINAL call took', async () => {
    const store = createInspectableMemoryRecordingStore();
    await createProvider({
      mode: 'record',
      inner: createFakeProvider().enqueue(GREETING),
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
      clock: steppedClock(7),
    }).complete(minimalRequest(), CTX);
    const replay = createProvider({
      mode: 'replay',
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
      clock: steppedClock(2),
    });
    const call = await replay.complete(minimalRequest(), CTX);
    expect(call.meta).toEqual({
      origin: 'recorded',
      requestHash: requestHash(minimalRequest()),
      latencyMs: 2,
      recordedLatencyMs: 7,
    });
  });

  it('M15: a three-turn tool loop is recorded and then replayed, every turn a hit, identical bytes', async () => {
    const [turn1, turn2, turn3] = toolLoopRequests();
    const answers: ProviderResponse[] = [
      {
        text: '',
        toolCalls: [{ id: 'call_1', name: 'get_weather', arguments: { city: 'Oslo' } }],
        finishReason: 'tool_calls',
        usage: { inputTokens: 10, outputTokens: 4 },
        resolvedModel: 'fake-model-1',
      },
      sampleResponse('It is 4 degrees in Oslo.'),
      sampleResponse('Bergen is 7 degrees.'),
    ];
    const store = createInspectableMemoryRecordingStore();
    const fake = createFakeProvider().enqueue(...answers);
    const record = createProvider({
      mode: 'record',
      inner: fake,
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    });
    const recorded: string[] = [];
    for (const turn of [turn1, turn2, turn3])
      recorded.push(bytes(await record.complete(turn, CTX)));
    const replay = createProvider({
      mode: 'replay',
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    });
    const replayed: string[] = [];
    for (const turn of [turn1, turn2, turn3])
      replayed.push(bytes(await replay.complete(turn, CTX)));
    expect(replayed).toEqual(recorded);
    expect(recorded[0]).toContain('"id":"call_1"');
    expect(fake.calls).toHaveLength(3);
    expect(store.count()).toBe(3);
  });

  it('H6b: the request hash in meta ignores sampleIndex, timeoutMs, traceId and signal', async () => {
    const fake = createFakeProvider();
    const provider = createProvider({ mode: 'live', inner: fake });
    const expected = requestHash(minimalRequest());
    const contexts = [
      { sampleIndex: 0 },
      { sampleIndex: 7 },
      { sampleIndex: 0, timeoutMs: 5 },
      { sampleIndex: 0, traceId: 'trace-1' },
      { sampleIndex: 0, signal: new AbortController().signal },
    ];
    for (const ctx of contexts) {
      expect((await provider.complete(minimalRequest(), ctx)).meta.requestHash).toBe(expected);
    }
  });

  it('M16a: a __proto__ key in a request reaches the inner as data and pollutes nothing', async () => {
    const seen: unknown[] = [];
    const provider = createProvider({ mode: 'live', inner: capturingAdapter(seen, GREETING) });
    const call = await provider.complete(protoRequest(protoArgs()), CTX);
    expect(hasOwnProtoKey(seen[0])).toBe(true);
    expectPrototypesIntact(seen[0]);
    expect(call.meta.requestHash).toBe(requestHash(protoRequest(protoArgs())));
    expect(call.meta.requestHash).not.toBe(requestHash(protoRequest({ n: 1 })));
  });

  it('M16b: a __proto__ key in a request and a response survives record and replay', async () => {
    const store = createInspectableMemoryRecordingStore();
    const response = protoResponse();
    await createProvider({
      mode: 'record',
      inner: capturingAdapter([], response),
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    }).complete(protoRequest(protoArgs()), CTX);
    const replay = createProvider({
      mode: 'replay',
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    });
    const call = await replay.complete(protoRequest(protoArgs()), CTX);
    expect(hasOwnProtoKey(call.response)).toBe(true);
    expect(bytes(call)).toBe(canonicalResponseString(response));
    expectPrototypesIntact(call.response.toolCalls[0]?.arguments);
  });

  it('M17: record mode with a corrupt entry at the key fails loudly and does not call the inner', async () => {
    const store = createInspectableMemoryRecordingStore();
    const key = keyOf({
      recordingId: RECORDING,
      requestHash: requestHash(minimalRequest()),
      sampleIndex: 0,
    });
    store.writeRaw(ORG_A, key, '{not json');
    const fake = createFakeProvider();
    const provider = createProvider({
      mode: 'record',
      inner: fake,
      store: store.forOrg(ORG_A),
      recordingId: RECORDING,
    });
    await expect(provider.complete(minimalRequest(), CTX)).rejects.toBeInstanceOf(
      RecordingIntegrityError,
    );
    expect(fake.calls).toHaveLength(0);
  });
});
