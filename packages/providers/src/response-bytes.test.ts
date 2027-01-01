import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { CANARY } from '../test-support/fixtures.js';
import { randomJson, shuffleKeys } from '../test-support/generate.js';
import { Rng } from '../test-support/prng.js';
import {
  canonicalCallBytes,
  canonicalResponseBytes,
  canonicalResponseString,
} from './response-bytes.js';
import type { ProviderCall, ProviderResponse } from './response.js';

// `sha256sum` of the hand-written canonical files (docs/results/m3b1-golden-oracle.txt), not computed by the code.
const GOLDEN_DIGESTS = [
  '921eb4da3324c312aded7e361bd643d5c827479bbbcfc6799381899e2f5191a9',
  '1c6440693445f53e8def6d6115cdd472b4248a0bedb48d6c5197cb458e0fb44c',
];

function goldenFile(n: number): Buffer {
  return readFileSync(
    new URL(`../test-support/golden/response-${String(n)}.canonical.txt`, import.meta.url),
  );
}

function response1(): ProviderResponse {
  return {
    text: 'It is 4 degrees.',
    toolCalls: [{ id: 'call_1', name: 'get_weather', arguments: { city: 'Oslo' } }],
    finishReason: 'tool_calls',
    usage: { inputTokens: 12, outputTokens: 7 },
    resolvedModel: 'fake-model-1-2027-01-01',
  };
}

function response2(): ProviderResponse {
  return {
    text: 'Grüße 😀\n',
    toolCalls: [],
    finishReason: 'stop',
    usage: { inputTokens: null, outputTokens: null },
    resolvedModel: null,
  };
}

function callOf(
  response: ProviderResponse,
  meta: Partial<ProviderCall['meta']> = {},
): ProviderCall {
  return {
    response,
    meta: { origin: 'live', requestHash: `v1-${'0'.repeat(64)}`, latencyMs: 1, ...meta },
  };
}

describe('B1 golden bytes', () => {
  const fixtures = [response1(), response2()].map((response, i) => [i + 1, response] as const);

  it.each(fixtures)(
    'response %i: bytes equal the hand-written file and hash to the sha256sum digest',
    (n, response) => {
      const bytes = canonicalResponseBytes(response);
      expect(bytes).toBeInstanceOf(Uint8Array);
      expect(Buffer.compare(Buffer.from(bytes), goldenFile(n))).toBe(0);
      expect(canonicalResponseString(response)).toBe(goldenFile(n).toString('utf8'));
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(GOLDEN_DIGESTS[n - 1]);
    },
  );

  it('every field of the response is in the bytes, including tool-call ids (a replayed tool loop needs them)', () => {
    const original = Buffer.from(canonicalResponseBytes(response1()));
    const base = response1();
    const changes: [string, ProviderResponse][] = [
      ['text', { ...base, text: `${base.text}x` }],
      ['finishReason', { ...base, finishReason: 'stop' }],
      ['usage.inputTokens', { ...base, usage: { ...base.usage, inputTokens: 13 } }],
      ['usage.outputTokens', { ...base, usage: { ...base.usage, outputTokens: null } }],
      ['resolvedModel', { ...base, resolvedModel: null }],
      [
        'toolCalls[0].id',
        { ...base, toolCalls: base.toolCalls.map((c) => ({ ...c, id: 'call_2' })) },
      ],
      [
        'toolCalls[0].name',
        { ...base, toolCalls: base.toolCalls.map((c) => ({ ...c, name: 'other' })) },
      ],
      [
        'toolCalls[0].arguments',
        {
          ...base,
          toolCalls: base.toolCalls.map((c) => ({ ...c, arguments: { city: 'Bergen' } })),
        },
      ],
      ['toolCalls length', { ...base, toolCalls: [] }],
    ];
    for (const [field, changed] of changes) {
      expect(Buffer.from(canonicalResponseBytes(changed)).equals(original), field).toBe(false);
    }
  });
});

describe('B2 what is excluded from the compared bytes', () => {
  it('latency, origin, request hash and recorded latency do not change the bytes of a call', () => {
    const base = Buffer.from(canonicalCallBytes(callOf(response1())));
    const variants = [
      callOf(response1(), { origin: 'recorded' }),
      callOf(response1(), { latencyMs: 99_999 }),
      callOf(response1(), { recordedLatencyMs: 1234 }),
      callOf(response1(), { requestHash: `v1-${'f'.repeat(64)}` }),
    ];
    for (const variant of variants) {
      expect(Buffer.from(canonicalCallBytes(variant)).equals(base)).toBe(true);
    }
    expect(base.equals(Buffer.from(canonicalResponseBytes(response1())))).toBe(true);
  });

  it('key order is irrelevant: 200 random responses with every object reshuffled give equal bytes', () => {
    for (let i = 0; i < 200; i++) {
      const seed = 5000 + i;
      const rng = new Rng(seed);
      const response: ProviderResponse = {
        text: rng.pick(['', 'alpha', 'Zürich', '日本語']),
        toolCalls: Array.from({ length: rng.int(3) }, (_unused, j) => ({
          id: `call_${String(j)}`,
          name: rng.pick(['a', 'b']),
          arguments: randomJson(rng),
        })),
        finishReason: rng.pick([
          'stop',
          'length',
          'tool_calls',
          'content_filter',
          'other',
        ] as const),
        usage: { inputTokens: rng.int(1000), outputTokens: rng.bool() ? null : rng.int(1000) },
        resolvedModel: rng.bool() ? 'm-1' : null,
      };
      const shuffled = shuffleKeys(response, new Rng(seed ^ 0x9e3779b9));
      expect(
        Buffer.from(canonicalResponseBytes(shuffled)).equals(
          Buffer.from(canonicalResponseBytes(response)),
        ),
        `seed ${String(seed)}`,
      ).toBe(true);
    }
  });

  it.each(['latencyMs', 'recordedAt', 'origin'])(
    'a response carrying %s is refused, so timing data cannot ride inside the compared bytes',
    (field) => {
      expect(() => canonicalResponseBytes({ ...response1(), [field]: 5 })).toThrow(TypeError);
    },
  );
});

describe('B3 invalid input and hygiene', () => {
  it.each([null, 'text', 42, {}])('throws TypeError for %j', (input) => {
    expect(() => canonicalResponseBytes(input)).toThrow(TypeError);
    expect(() => canonicalResponseString(input)).toThrow(TypeError);
  });

  it('the error does not echo a planted value', () => {
    try {
      canonicalResponseBytes({ ...response1(), headers: { authorization: CANARY } });
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).not.toContain(CANARY);
    }
  });

  it('hashes a deep-frozen response and returns a fresh array each time', () => {
    const frozen = Object.freeze({
      ...response1(),
      toolCalls: Object.freeze([
        Object.freeze({ id: 'c', name: 'n', arguments: Object.freeze({ k: 1 }) }),
      ]),
      usage: Object.freeze({ inputTokens: 1, outputTokens: 2 }),
    });
    const a = canonicalResponseBytes(frozen);
    const b = canonicalResponseBytes(frozen);
    expect(a).not.toBe(b);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});
