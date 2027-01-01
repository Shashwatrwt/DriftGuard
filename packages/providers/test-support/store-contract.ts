import type { JsonValue } from '@driftguard/core';
import { describe, expect, it } from 'vitest';

import {
  InvalidRecordingKeyError,
  RecordingIntegrityError,
  canonicalResponseString,
  requestHash,
} from '../src/index.js';
import type { IntegrityReason, ProviderRequest, ProviderResponse } from '../src/index.js';
import type { NewRecording, RecordingKey, RecordingStore } from '../src/store/types.js';
import { CANARY, minimalRequest } from './fixtures.js';

export const ORG_A = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5b';
export const ORG_B = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5c';

/**
 * What the contract needs from a store implementation beyond the public interface: raw access to what is stored,
 * so tests can plant a tampered entry and scan everything that was written. The memory and file stores each
 * provide one.
 */
export interface StoreHarness {
  store: RecordingStore;
  readRaw(orgId: string, key: RecordingKey): Promise<string | null>;
  /** Writes text as-is at the location of a key, bypassing every check. */
  writeRaw(orgId: string, key: RecordingKey, text: string): Promise<void>;
  /** Every stored byte, as text, for scans. */
  dumpAll(): Promise<string>;
  /** Number of stored entries across all orgs. */
  entryCount(): Promise<number>;
  /** `true` if no I/O happened at all (memory: nothing stored; file: the root was never created). */
  isUntouched(): Promise<boolean>;
  cleanup(): Promise<void>;
}

export function sampleResponse(text = 'hello'): ProviderResponse {
  return {
    text,
    toolCalls: [],
    finishReason: 'stop',
    usage: { inputTokens: 3, outputTokens: 5 },
    resolvedModel: 'fake-model-1',
  };
}

export function newRecording(
  overrides: Partial<{
    request: ProviderRequest;
    response: ProviderResponse;
    recordingId: string;
    sampleIndex: number;
  }> = {},
): NewRecording {
  const request = overrides.request ?? minimalRequest();
  return {
    recordingId: overrides.recordingId ?? 'rec-1',
    requestHash: requestHash(request),
    sampleIndex: overrides.sampleIndex ?? 0,
    request,
    response: overrides.response ?? sampleResponse(),
    meta: { recordedAt: '2027-01-01T00:00:00.000Z', latencyMs: 12, adapter: 'fake' },
  };
}

export function keyOf(recording: RecordingKey): RecordingKey {
  return {
    recordingId: recording.recordingId,
    requestHash: recording.requestHash,
    sampleIndex: recording.sampleIndex,
  };
}

/** A recording whose key fields are replaced by (possibly malformed) values the types would not allow. */
function withKeyFields(recording: NewRecording, patch: Record<string, unknown>): NewRecording {
  return { ...recording, ...patch };
}

/** Captures what a promise rejects with. Fails the test if it resolves. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection, but the call resolved');
}

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw, but the call returned');
}

function expectInvalidKey(error: unknown, field: string, badValue?: unknown): void {
  expect(error).toBeInstanceOf(InvalidRecordingKeyError);
  expect((error as InvalidRecordingKeyError).field).toBe(field);
  if (typeof badValue === 'string' && badValue !== '') {
    expect((error as Error).message).not.toContain(badValue);
  }
}

export function protoArgs(): JsonValue {
  // JSON.parse defines an OWN `__proto__` property; an object literal would set the prototype instead.
  return JSON.parse('{"__proto__":{"polluted":true},"n":1}') as JsonValue;
}

export function protoRequest(args: JsonValue): ProviderRequest {
  const base = minimalRequest();
  return {
    ...base,
    messages: [
      ...base.messages,
      {
        role: 'assistant',
        content: [{ type: 'tool_call', id: 'call_1', name: 'lookup', arguments: args }],
      },
      {
        role: 'tool',
        content: [{ type: 'tool_result', toolCallId: 'call_1', content: args }],
      },
    ],
  };
}

export function protoResponse(): ProviderResponse {
  return {
    ...sampleResponse('tool time'),
    toolCalls: [{ id: 'call_2', name: 'lookup', arguments: protoArgs() }],
    finishReason: 'tool_calls',
  };
}

/** Does any object inside `value` have an OWN key named `__proto__`? */
export function hasOwnProtoKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasOwnProtoKey);
  if (typeof value === 'object' && value !== null) {
    return Object.keys(value).some(
      (key) => key === '__proto__' || hasOwnProtoKey((value as Record<string, unknown>)[key]),
    );
  }
  return false;
}

export function expectPrototypesIntact(value: unknown): void {
  expect('polluted' in {}).toBe(false);
  expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
  if (typeof value === 'object' && value !== null) {
    expect(Object.getPrototypeOf(value)).toBe(
      Array.isArray(value) ? Array.prototype : Object.prototype,
    );
  }
}

const BAD_ORG_IDS: [string, unknown][] = [
  ['path traversal', '../x'],
  ['uppercase uuid', ORG_A.toUpperCase()],
  ['empty', ''],
  ['not a uuid', 'not-a-uuid'],
  ['not a string', 123],
];

const BAD_RECORDING_IDS: [string, string][] = [
  ['path traversal', '../x'],
  ['uppercase', 'Abc'],
  ['empty', ''],
  ['65 characters', 'a'.repeat(65)],
];

const OTHER_HASH = `v1-${'a'.repeat(64)}`;
const BAD_REQUEST_HASHES: [string, string][] = [
  ['wrong version prefix', `v2-${'a'.repeat(64)}`],
  ['uppercase hex', `v1-${'A'.repeat(64)}`],
  ['63 hex characters', `v1-${'a'.repeat(63)}`],
  ['65 hex characters', `v1-${'a'.repeat(65)}`],
  ['path traversal', '../x'],
  ['empty', ''],
];

const BAD_SAMPLE_INDEXES: [string, unknown][] = [
  ['negative', -1],
  ['above the cap', 1000],
  ['fractional', 1.5],
  ['NaN', Number.NaN],
  ['a string', '0'],
];

/**
 * The behaviour every RecordingStore must have. Runs unchanged against the memory and the file store, so the two
 * cannot drift apart. Oracles are literals here, never imported from the implementation.
 */
export function describeStoreContract(name: string, make: () => Promise<StoreHarness>): void {
  describe(`recording store contract: ${name}`, () => {
    async function withHarness(body: (h: StoreHarness) => Promise<void>): Promise<void> {
      const harness = await make();
      try {
        await body(harness);
      } finally {
        await harness.cleanup();
      }
    }

    it('SC1: an empty store returns null', async () => {
      await withHarness(async (h) => {
        expect(await h.store.forOrg(ORG_A).get(keyOf(newRecording()))).toBeNull();
      });
    });

    it('SC2: a put entry is returned by get, stamped with the bound org', async () => {
      await withHarness(async (h) => {
        const org = h.store.forOrg(ORG_A);
        const recording = newRecording();
        const put = await org.putIfAbsent(recording);
        expect(put.stored).toBe(true);
        expect(put.entry).toEqual({
          format: 'driftguard.recording',
          v: 1,
          orgId: ORG_A,
          ...recording,
        });
        expect(await org.get(keyOf(recording))).toEqual(put.entry);
        expect(org.orgId).toBe(ORG_A);
      });
    });

    it('SC3: the first write wins; a second put returns the first value', async () => {
      await withHarness(async (h) => {
        const org = h.store.forOrg(ORG_A);
        const first = newRecording({ response: sampleResponse('first') });
        const second = newRecording({ response: sampleResponse('second') });
        expect((await org.putIfAbsent(first)).stored).toBe(true);
        const again = await org.putIfAbsent(second);
        expect(again.stored).toBe(false);
        expect(again.entry.response.text).toBe('first');
        expect((await org.get(keyOf(first)))?.response.text).toBe('first');
        expect(await h.entryCount()).toBe(1);
      });
    });

    it('SC4: org B cannot read what org A stored, and each org keeps its own value', async () => {
      await withHarness(async (h) => {
        const recording = newRecording({ response: sampleResponse('for A') });
        await h.store.forOrg(ORG_A).putIfAbsent(recording);
        expect(await h.store.forOrg(ORG_B).get(keyOf(recording))).toBeNull();
        const putB = await h.store
          .forOrg(ORG_B)
          .putIfAbsent(newRecording({ response: sampleResponse('for B') }));
        expect(putB.stored).toBe(true);
        expect((await h.store.forOrg(ORG_A).get(keyOf(recording)))?.response.text).toBe('for A');
        expect((await h.store.forOrg(ORG_B).get(keyOf(recording)))?.response.text).toBe('for B');
      });
    });

    it.each(BAD_ORG_IDS)(
      'SC5: forOrg rejects an orgId that is %s, before any I/O',
      async (_label, bad) => {
        await withHarness(async (h) => {
          expectInvalidKey(
            thrownBy(() => h.store.forOrg(bad as string)),
            'orgId',
            bad,
          );
          expect(await h.isUntouched()).toBe(true);
        });
      },
    );

    it('SC6: returned entries are fresh copies; mutating one changes nothing stored', async () => {
      await withHarness(async (h) => {
        const org = h.store.forOrg(ORG_A);
        const recording = newRecording();
        const put = await org.putIfAbsent(recording);
        put.entry.response.text = 'mutated after put';
        const first = await org.get(keyOf(recording));
        expect(first?.response.text).toBe('hello');
        if (first !== null) {
          first.response.text = 'mutated after get';
          first.request.model = 'mutated';
        }
        const second = await org.get(keyOf(recording));
        expect(second?.response.text).toBe('hello');
        expect(second?.request.model).toBe('fake-model-1');
      });
    });

    it.each<[string, (recording: NewRecording) => unknown]>([
      ['top level', (r) => ({ ...r, headers: { authorization: CANARY } })],
      ['inside the request', (r) => ({ ...r, request: { ...r.request, apiKey: CANARY } })],
      [
        'inside the response',
        (r) => ({ ...r, response: { ...r.response, headers: { k: CANARY } } }),
      ],
    ])(
      'SC7: an extra key %s is rejected at put with no value in the error',
      async (_label, build) => {
        await withHarness(async (h) => {
          const org = h.store.forOrg(ORG_A);
          const error = await rejection(org.putIfAbsent(build(newRecording()) as NewRecording));
          expect(error).toBeInstanceOf(TypeError);
          expect((error as Error).message).not.toContain(CANARY);
          expect(await h.entryCount()).toBe(0);
        });
      },
    );

    const TAMPERS: [string, IntegrityReason, (raw: string) => string][] = [
      ['a different org', 'org_mismatch', (raw) => edit(raw, (d) => (d.orgId = ORG_B))],
      [
        'a different recording id',
        'recording_mismatch',
        (raw) => edit(raw, (d) => (d.recordingId = 'other-set')),
      ],
      [
        'a different sample index',
        'sample_mismatch',
        (raw) => edit(raw, (d) => (d.sampleIndex = 1)),
      ],
      [
        'a different requestHash field',
        'hash_mismatch',
        (raw) => edit(raw, (d) => (d.requestHash = OTHER_HASH)),
      ],
      [
        'an edited request',
        'hash_mismatch',
        (raw) => edit(raw, (d) => ((d.request as { model: string }).model = 'other-model')),
      ],
      ['text that is not JSON', 'unparsable', () => '{not json'],
      [
        'an extra key',
        'schema',
        (raw) => edit(raw, (d) => (d.headers = { authorization: CANARY })),
      ],
    ];

    function edit(raw: string, change: (doc: Record<string, unknown>) => unknown): string {
      const doc = JSON.parse(raw) as Record<string, unknown>;
      change(doc);
      return JSON.stringify(doc);
    }

    it.each(TAMPERS)(
      'SC8: a stored entry with %s fails its integrity check (%s)',
      async (_label, reason, change) => {
        await withHarness(async (h) => {
          const org = h.store.forOrg(ORG_A);
          const recording = newRecording();
          await org.putIfAbsent(recording);
          const raw = await h.readRaw(ORG_A, keyOf(recording));
          if (raw === null) throw new Error('the entry was not stored');
          await h.writeRaw(ORG_A, keyOf(recording), change(raw));
          const error = await rejection(org.get(keyOf(recording)));
          expect(error).toBeInstanceOf(RecordingIntegrityError);
          expect((error as RecordingIntegrityError).reason).toBe(reason);
          expect((error as Error).message).not.toContain(CANARY);
        });
      },
    );

    it.each(BAD_RECORDING_IDS)(
      'SC9: a recordingId that is %s is rejected by get and put, nothing is created',
      async (_label, bad) => {
        await withHarness(async (h) => {
          const org = h.store.forOrg(ORG_A);
          const recording = newRecording();
          expectInvalidKey(
            await rejection(org.get({ ...keyOf(recording), recordingId: bad })),
            'recordingId',
            bad,
          );
          expectInvalidKey(
            await rejection(org.putIfAbsent(withKeyFields(recording, { recordingId: bad }))),
            'recordingId',
            bad,
          );
          expect(await h.isUntouched()).toBe(true);
        });
      },
    );

    it('SC9b: a recordingId of 1 and of 64 valid characters is accepted', async () => {
      await withHarness(async (h) => {
        const org = h.store.forOrg(ORG_A);
        for (const recordingId of ['a', `9${'-'.repeat(62)}z`]) {
          const recording = newRecording({ recordingId });
          expect((await org.putIfAbsent(recording)).stored).toBe(true);
          expect((await org.get(keyOf(recording)))?.recordingId).toBe(recordingId);
        }
      });
    });

    it.each(BAD_REQUEST_HASHES)(
      'SC10: a requestHash with %s is rejected by get and put, nothing is created',
      async (_label, bad) => {
        await withHarness(async (h) => {
          const org = h.store.forOrg(ORG_A);
          const recording = newRecording();
          expectInvalidKey(
            await rejection(org.get({ ...keyOf(recording), requestHash: bad })),
            'requestHash',
            bad,
          );
          expectInvalidKey(
            await rejection(org.putIfAbsent(withKeyFields(recording, { requestHash: bad }))),
            'requestHash',
            bad,
          );
          expect(await h.isUntouched()).toBe(true);
        });
      },
    );

    it.each(BAD_SAMPLE_INDEXES)(
      'SC11: a sampleIndex that is %s is rejected by get and put, nothing is created',
      async (_label, bad) => {
        await withHarness(async (h) => {
          const org = h.store.forOrg(ORG_A);
          const recording = newRecording();
          expectInvalidKey(
            await rejection(org.get({ ...keyOf(recording), sampleIndex: bad as number })),
            'sampleIndex',
          );
          expectInvalidKey(
            await rejection(org.putIfAbsent(withKeyFields(recording, { sampleIndex: bad }))),
            'sampleIndex',
          );
          expect(await h.isUntouched()).toBe(true);
        });
      },
    );

    it('SC11b: sampleIndex 0 and 999 are accepted and are separate entries', async () => {
      await withHarness(async (h) => {
        const org = h.store.forOrg(ORG_A);
        for (const sampleIndex of [0, 999]) {
          const recording = newRecording({
            sampleIndex,
            response: sampleResponse(`s${String(sampleIndex)}`),
          });
          expect((await org.putIfAbsent(recording)).stored).toBe(true);
          expect((await org.get(keyOf(recording)))?.response.text).toBe(`s${String(sampleIndex)}`);
        }
        expect(await h.entryCount()).toBe(2);
      });
    });

    it('SC12: a request that does not hash to the given key is refused at put', async () => {
      await withHarness(async (h) => {
        const org = h.store.forOrg(ORG_A);
        const error = await rejection(
          org.putIfAbsent(withKeyFields(newRecording(), { requestHash: OTHER_HASH })),
        );
        expect(error).toBeInstanceOf(RecordingIntegrityError);
        expect((error as RecordingIntegrityError).reason).toBe('hash_mismatch');
        expect(await h.entryCount()).toBe(0);
      });
    });

    it.each<[string, (recording: NewRecording) => unknown]>([
      ['a negative latency', (r) => ({ ...r, meta: { ...r.meta, latencyMs: -1 } })],
      ['a fractional latency', (r) => ({ ...r, meta: { ...r.meta, latencyMs: 1.5 } })],
      [
        'a recordedAt that is not a timestamp',
        (r) => ({ ...r, meta: { ...r.meta, recordedAt: 'yesterday' } }),
      ],
      [
        'an adapter id with spaces and capitals',
        (r) => ({ ...r, meta: { ...r.meta, adapter: 'Bad Adapter' } }),
      ],
    ])('SC13: meta with %s is rejected at put', async (_label, build) => {
      await withHarness(async (h) => {
        const error = await rejection(
          h.store.forOrg(ORG_A).putIfAbsent(build(newRecording()) as NewRecording),
        );
        expect(error).toBeInstanceOf(TypeError);
        expect(await h.entryCount()).toBe(0);
      });
    });

    it('SC14a: a __proto__ key inside a request is hashed, kept and does not pollute', async () => {
      await withHarness(async (h) => {
        const org = h.store.forOrg(ORG_A);
        const request = protoRequest(protoArgs());
        const recording = newRecording({ request });
        expect(recording.requestHash).not.toBe(requestHash(protoRequest({ n: 1 })));
        await org.putIfAbsent(recording);
        const got = await org.get(keyOf(recording));
        expect(got).not.toBeNull();
        expect(hasOwnProtoKey(got?.request)).toBe(true);
        expect(requestHash(got?.request)).toBe(recording.requestHash);
        expectPrototypesIntact(got?.request.messages[1]?.content[0]);
        expectPrototypesIntact(protoArgs());
      });
    });

    it('SC14b: a __proto__ key inside a response is kept and round-trips byte for byte', async () => {
      await withHarness(async (h) => {
        const org = h.store.forOrg(ORG_A);
        const response = protoResponse();
        const recording = newRecording({ response });
        await org.putIfAbsent(recording);
        const got = await org.get(keyOf(recording));
        expect(hasOwnProtoKey(got?.response)).toBe(true);
        expect(canonicalResponseString(got?.response)).toBe(canonicalResponseString(response));
        expectPrototypesIntact(got?.response.toolCalls[0]?.arguments);
      });
    });

    it('SC14c: the stored entry text keeps the key, and reading it twice gives the same entry', async () => {
      await withHarness(async (h) => {
        const org = h.store.forOrg(ORG_A);
        const recording = newRecording({
          request: protoRequest(protoArgs()),
          response: protoResponse(),
        });
        await org.putIfAbsent(recording);
        const raw = await h.readRaw(ORG_A, keyOf(recording));
        expect(raw).toContain('"__proto__":{"polluted":true}');
        const first = await org.get(keyOf(recording));
        const second = await org.get(keyOf(recording));
        expect(second).toEqual(first);
        expect(hasOwnProtoKey(first)).toBe(true);
        expect('polluted' in {}).toBe(false);
      });
    });
  });
}
