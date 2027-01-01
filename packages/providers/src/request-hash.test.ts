import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  CANARY,
  goldenRequests,
  minimalRequest,
  toolLoopRequests,
} from '../test-support/fixtures.js';
import { countReorderedObjects, randomRequest, shuffleKeys } from '../test-support/generate.js';
import { canonicalOf, mutationsFor } from '../test-support/mutate.js';
import { Rng } from '../test-support/prng.js';
import { RequestValidationError } from './errors.js';
import { REQUEST_KEY_VERSION, canonicalRequestDocument, requestHash } from './request-hash.js';
import { providerRequestSchema } from './request.js';
import type { ProviderRequest } from './request.js';

// `sha256sum` of the hand-written canonical files (docs/results/m3b1-golden-oracle.txt), not computed by the code.
const GOLDEN_DIGESTS = [
  '81f82078854e7d457557086de478314816d3ddafec835a62d4dbde3b49da9ccf',
  '3486bd32ae5e18cb56a81c0bd25d9a88e008f92610d35da29cf7962220f88afd',
  '1673bd9976fa74157d6b9bf2bed5d91872cbb872861b80902cb84e559b4ad99b',
  '63dd887ee35eed9cbe257626cf44ca8bff1218a5d5f01f45b21f25080b15b408',
];

function golden(n: number): string {
  return readFileSync(
    new URL(`../test-support/golden/request-${String(n)}.canonical.txt`, import.meta.url),
    'utf8',
  );
}

describe('H1 golden hashes', () => {
  const fixtures = goldenRequests().map((request, index) => [index, request] as const);
  it.each(fixtures)(
    'fixture %i: the document equals the hand-written file and the key equals the sha256sum digest',
    (index, request) => {
      expect(canonicalRequestDocument(request)).toBe(golden(index + 1));
      expect(requestHash(request)).toBe(`v1-${GOLDEN_DIGESTS[index] ?? 'missing'}`);
    },
  );

  it('the fixtures are four different requests', () => {
    expect(new Set(GOLDEN_DIGESTS).size).toBe(4);
  });
});

describe('H2 key format and arity', () => {
  it('is v1- plus 64 lowercase hex characters', () => {
    expect(requestHash(minimalRequest())).toMatch(/^v1-[0-9a-f]{64}$/);
    expect(REQUEST_KEY_VERSION).toBe('v1');
  });

  it('takes exactly one argument, so no per-call context can influence the key', () => {
    expect(requestHash.length).toBe(1);
    expect(canonicalRequestDocument.length).toBe(1);
  });
});

describe('H3 property: object key order is irrelevant', () => {
  it('500 seeded requests, every object reshuffled, hash unchanged', () => {
    let reordered = 0;
    for (let i = 0; i < 500; i++) {
      const seed = 7000 + i;
      const request = randomRequest(new Rng(seed));
      const shuffled = shuffleKeys(request, new Rng(seed ^ 0x5bd1e995));
      expect(requestHash(shuffled), `seed ${String(seed)}`).toBe(requestHash(request));
      if (countReorderedObjects(request, shuffled) > 0) reordered++;
    }
    // Vacuity guard: the shuffle really changed the key order of (almost) every request.
    expect(reordered).toBeGreaterThanOrEqual(475);
  });
});

describe('H4 property: any meaningful change alters the hash', () => {
  // Shapes that must have been mutated at least once across the run (a generator that never reaches a field
  // would otherwise pass vacuously). Literal list, by hand.
  const REQUIRED_SHAPES = [
    'provider',
    'model',
    'system',
    'messages.*.content.*.text',
    'messages.*.content.*.id',
    'messages.*.content.*.name',
    'messages.*.content.*.toolCallId',
    'messages.*.content.*.isError',
    'messages.-',
    'messages.swap',
    'messages.+',
    'messages.*.content.-',
    'tools',
    'tools.*.name',
    'tools.*.description',
    'tools.-',
    'toolChoice',
    'params',
    'params.temperature',
    'params.topP',
    'params.maxOutputTokens',
    'params.seed',
    'params.stop',
    'params.stop.*',
    'params.stop.-',
    'responseFormat',
    'responseFormat.type',
    'responseFormat.name',
  ];
  const ALLOWED_EXCLUDED = ['messages.*.content.*.type', 'messages.*.role', 'responseFormat.type'];

  // Explicit per-test timeout. This test is CPU-bound: about 9,000 mutations, each schema-parsed and hashed twice.
  // Measured locally at 2718 ms (4 cores, 12 Vitest workers at once, docs/results/m3b1-ci-fix-baseline.txt), already
  // over half of Vitest's 5000 ms default, and a CI runner that started all workers at once timed out. 30 s is 11x
  // the local time. The workload (200 requests, every leaf) and the 5% skipped-no-op bound below are unchanged.
  it('200 requests x every leaf and structural change: a different request gives a different hash', () => {
    let attempted = 0;
    let skippedNoop = 0;
    let skippedInvalid = 0;
    let asserted = 0;
    const covered = new Set<string>();
    const excluded = new Set<string>();

    for (let i = 0; i < 200; i++) {
      const seed = 9000 + i;
      const original = randomRequest(new Rng(seed));
      const originalHash = requestHash(original);
      const originalCanonical = canonicalOf(original);
      const set = mutationsFor(original);
      for (const shape of set.excludedShapes) excluded.add(shape);

      for (const mutation of set.mutations) {
        attempted++;
        const mutated = structuredClone(original);
        mutation.apply(mutated);
        if (!providerRequestSchema.safeParse(mutated).success) {
          skippedInvalid++;
          continue;
        }
        // Step 1: the mutation must really have changed the request, as the TEST sees it (core's canonicalJson on
        // the test's own object, never the code under test). A no-op is skipped and counted, not asserted.
        if (canonicalOf(mutated) === originalCanonical) {
          skippedNoop++;
          continue;
        }
        // Step 2: a different request must have a different key.
        asserted++;
        covered.add(mutation.shape);
        expect(requestHash(mutated), `seed ${String(seed)} ${mutation.label}`).not.toBe(
          originalHash,
        );
      }
    }

    process.stdout.write(
      `H4 mutations: attempted=${String(attempted)} asserted=${String(asserted)} ` +
        `skipped_noop=${String(skippedNoop)} skipped_invalid=${String(skippedInvalid)} ` +
        `skipped_fraction=${((skippedNoop + skippedInvalid) / attempted).toFixed(4)} ` +
        `excluded_shapes=${[...excluded].join(',')}\n`,
    );

    expect(attempted).toBeGreaterThan(5000);
    expect(asserted).toBe(attempted - skippedNoop - skippedInvalid);
    // The budget: a generator that mostly produces no-ops or invalid requests cannot pass.
    expect((skippedNoop + skippedInvalid) / attempted).toBeLessThanOrEqual(0.05);
    for (const required of REQUIRED_SHAPES) expect([...covered], required).toContain(required);
    for (const shape of excluded) expect(ALLOWED_EXCLUDED, shape).toContain(shape);
  }, 30_000);

  it('a request hashes equal to an independent deep copy of itself', () => {
    for (let i = 0; i < 50; i++) {
      const original = randomRequest(new Rng(31000 + i));
      expect(requestHash(structuredClone(original))).toBe(requestHash(original));
    }
  });
});

function text(...values: string[]): ProviderRequest['messages'] {
  return [
    { role: 'user', content: values.map((value) => ({ type: 'text' as const, text: value })) },
  ];
}

describe('H5 array order is significant', () => {
  it('swapping two messages changes the hash', () => {
    const [, , turn3] = toolLoopRequests();
    const swapped: ProviderRequest = {
      ...turn3,
      messages: [
        turn3.messages[4],
        turn3.messages[1],
        turn3.messages[2],
        turn3.messages[3],
        turn3.messages[0],
      ] as ProviderRequest['messages'],
    };
    expect(requestHash(swapped)).not.toBe(requestHash(turn3));
  });

  it('swapping two parts of one message changes the hash', () => {
    const a = { ...minimalRequest(), messages: text('first', 'second') };
    const b = { ...minimalRequest(), messages: text('second', 'first') };
    expect(requestHash(a)).not.toBe(requestHash(b));
  });

  it('swapping two tools changes the hash', () => {
    const one = { name: 'one', inputSchema: {} };
    const two = { name: 'two', inputSchema: {} };
    expect(requestHash({ ...minimalRequest(), tools: [one, two] })).not.toBe(
      requestHash({ ...minimalRequest(), tools: [two, one] }),
    );
  });

  it('swapping two stop sequences changes the hash', () => {
    expect(requestHash({ ...minimalRequest(), params: { stop: ['a', 'b'] } })).not.toBe(
      requestHash({ ...minimalRequest(), params: { stop: ['b', 'a'] } }),
    );
  });

  it('moving a boundary between two strings changes the hash (["ab","c"] vs ["a","bc"])', () => {
    expect(requestHash({ ...minimalRequest(), params: { stop: ['ab', 'c'] } })).not.toBe(
      requestHash({ ...minimalRequest(), params: { stop: ['a', 'bc'] } }),
    );
    expect(requestHash({ ...minimalRequest(), messages: text('ab', 'c') })).not.toBe(
      requestHash({ ...minimalRequest(), messages: text('a', 'bc') }),
    );
  });
});

describe('H6 operational and identity fields cannot enter the key', () => {
  it.each([
    'sampleIndex',
    'timeoutMs',
    'traceId',
    'signal',
    'orgId',
    'recordingId',
    'idempotencyKey',
    'runId',
    'attemptId',
    'caseId',
    'apiKey',
    'headers',
    'baseUrl',
  ])('a request carrying %s is refused, not hashed', (field) => {
    expect(() => requestHash({ ...minimalRequest(), [field]: CANARY })).toThrow(
      RequestValidationError,
    );
  });
});

describe('H7 absent, undefined and defaults', () => {
  it('an explicit undefined optional is the same request as an absent one', () => {
    const base = minimalRequest();
    expect(requestHash({ ...base, system: undefined })).toBe(requestHash(base));
    expect(requestHash({ ...base, tools: undefined, toolChoice: undefined })).toBe(
      requestHash(base),
    );
    expect(requestHash({ ...base, params: { seed: undefined, temperature: 0.5 } })).toBe(
      requestHash({ ...base, params: { temperature: 0.5 } }),
    );
    expect(
      requestHash({ ...base, tools: [{ name: 't', description: undefined, inputSchema: {} }] }),
    ).toBe(requestHash({ ...base, tools: [{ name: 't', inputSchema: {} }] }));
  });

  it('an absent optional is NOT the same as an explicit default (we do not know the provider default)', () => {
    const base = minimalRequest();
    const variants: Record<string, unknown>[] = [
      { params: {} },
      { params: { temperature: 1 } },
      { params: { seed: 0 } },
      { params: { stop: [] } },
      { toolChoice: 'auto' },
      { tools: [] },
      { responseFormat: { type: 'text' } },
    ];
    const hashes = new Set([
      requestHash(base),
      ...variants.map((v) => requestHash({ ...base, ...v })),
    ]);
    expect(hashes.size).toBe(variants.length + 1);
  });

  it('text is hashed as sent: NFC and NFD forms of the same letter differ', () => {
    const nfc = { ...minimalRequest(), messages: text('\u00e9') };
    const nfd = { ...minimalRequest(), messages: text('e\u0301') };
    expect(requestHash(nfc)).not.toBe(requestHash(nfd));
  });

  it('a key named __proto__ inside free JSON is hashed, not dropped', () => {
    const withProto = JSON.parse('{"__proto__":{"x":1}}') as unknown;
    const a = { ...minimalRequest(), tools: [{ name: 't', inputSchema: withProto }] };
    const b = { ...minimalRequest(), tools: [{ name: 't', inputSchema: {} }] };
    expect(requestHash(a)).not.toBe(requestHash(b));
  });
});

describe('H8 no input mutation', () => {
  function deepFreeze<T>(value: T): T {
    if (typeof value === 'object' && value !== null) {
      for (const item of Object.values(value)) deepFreeze(item);
      Object.freeze(value);
    }
    return value;
  }

  it('hashes a deep-frozen request and leaves it unchanged', () => {
    const request = deepFreeze(structuredClone(toolLoopRequests()[2]));
    const before = JSON.stringify(request);
    const first = requestHash(request);
    expect(requestHash(request)).toBe(first);
    expect(JSON.stringify(request)).toBe(before);
  });
});

describe('H10 invalid input is refused, never hashed', () => {
  it.each([null, 'text', 42, [], {}, { ...minimalRequest(), model: '' }])(
    'throws RequestValidationError for %j',
    (input) => {
      expect(() => requestHash(input)).toThrow(RequestValidationError);
      expect(() => canonicalRequestDocument(input)).toThrow(RequestValidationError);
    },
  );

  it('the error does not echo a planted value', () => {
    try {
      requestHash({ ...minimalRequest(), apiKey: CANARY });
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(RequestValidationError);
      expect(JSON.stringify((error as RequestValidationError).issues)).not.toContain(CANARY);
      expect((error as Error).message).not.toContain(CANARY);
    }
  });
});
