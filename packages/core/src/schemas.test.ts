import { describe, expect, it } from 'vitest';

import {
  ATTEMPT_STATUSES,
  ERROR_KINDS,
  GATE_MODES,
  RESULT_STATUSES,
  RUN_MODES,
  RUN_STATUSES,
  RUN_TRIGGERS,
  SCORER_KINDS,
  attemptStatusSchema,
  gateModeSchema,
  runModeSchema,
  runStatusSchema,
} from './enums.js';
import { MAX_JSON_BYTES, MAX_JSON_DEPTH, MAX_JSONB_TEXT_BYTES } from './json.js';
import { jsonbTextBytes } from './jsonb-text.js';
import {
  agentConfigSchema,
  boundedJsonSchema,
  caseCheckSchema,
  gatePolicySchema,
  tagsSchema,
} from './schemas.js';

describe('enums', () => {
  it('match the values the spec and migration 0001 define', () => {
    expect(GATE_MODES).toEqual(['statistical', 'hard']);
    expect(RUN_MODES).toEqual(['live', 'replay']);
    expect(RUN_STATUSES).toEqual(['queued', 'running', 'completed', 'failed', 'canceled']);
    expect(RUN_TRIGGERS).toEqual(['manual', 'ci', 'schedule']);
    expect(ATTEMPT_STATUSES).toEqual(['queued', 'running', 'succeeded', 'errored', 'canceled']);
    expect(ERROR_KINDS).toEqual(['agent', 'infra']);
    expect(RESULT_STATUSES).toEqual(['ok', 'error']);
    expect(SCORER_KINDS).toEqual(['check']);
  });

  it('Zod enums accept exactly the listed values', () => {
    for (const v of GATE_MODES) expect(gateModeSchema.safeParse(v).success).toBe(true);
    for (const v of RUN_MODES) expect(runModeSchema.safeParse(v).success).toBe(true);
    for (const v of RUN_STATUSES) expect(runStatusSchema.safeParse(v).success).toBe(true);
    for (const v of ATTEMPT_STATUSES) expect(attemptStatusSchema.safeParse(v).success).toBe(true);
    expect(gateModeSchema.safeParse('soft').success).toBe(false);
    expect(runModeSchema.safeParse('LIVE').success).toBe(false);
  });
});

describe('boundedJsonSchema (untrusted jsonb input)', () => {
  it('accepts ordinary JSON', () => {
    expect(boundedJsonSchema.parse({ a: [1, 'x', null, { b: true }] })).toEqual({
      a: [1, 'x', null, { b: true }],
    });
  });

  it('rejects non-JSON values', () => {
    for (const bad of [undefined, Number.NaN, () => 1, 1n, new Date(0)]) {
      expect(boundedJsonSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('accepts nesting at the depth limit and rejects one level deeper (cleanly, no stack overflow)', () => {
    const nest = (depth: number): unknown => {
      let v: unknown = 1;
      for (let i = 0; i < depth; i++) v = [v];
      return v;
    };
    expect(boundedJsonSchema.safeParse(nest(MAX_JSON_DEPTH)).success).toBe(true);
    expect(boundedJsonSchema.safeParse(nest(MAX_JSON_DEPTH + 1)).success).toBe(false);
    expect(boundedJsonSchema.safeParse(nest(100_000)).success).toBe(false);
  });

  it('rejects canonical JSON over the byte limit and accepts one at it', () => {
    // {"s":"<n x>"} is 8 bytes of framing.
    const fits = { s: 'x'.repeat(MAX_JSON_BYTES - 8) };
    const over = { s: 'x'.repeat(MAX_JSON_BYTES - 7) };
    expect(boundedJsonSchema.safeParse(fits).success).toBe(true);
    expect(boundedJsonSchema.safeParse(over).success).toBe(false);
  });

  it('counts bytes, not characters', () => {
    expect(boundedJsonSchema.safeParse({ s: 'é'.repeat(MAX_JSON_BYTES / 2) }).success).toBe(false);
  });

  // Explicit timeout (not the 5 s default, and no global change): the work is CPU-bound and cannot shrink without
  // weakening the claim, which needs exactly this boundary value. Measured: 162 to 204 ms alone (11 runs), 338 to
  // 745 ms in 4 parallel `pnpm test` runs, 4153 and 5377 ms in the two M2b-1 runs on a more loaded machine.
  // 11 s = ceil(2 x 5.377 s), twice the worst observed. docs/results/test-stability-timeouts.txt
  it('accepts 1 MiB of compact JSON whose jsonb text form is the worst structural case (about 1.5x)', () => {
    // [0,0,...,0]: 2 compact bytes per element, 3 in jsonb text. 524,287 elements = 1,048,575 compact bytes.
    const zeros = Array<number>(524_287).fill(0);
    expect(Buffer.byteLength(JSON.stringify(zeros))).toBe(MAX_JSON_BYTES - 1);
    expect(jsonbTextBytes(zeros)).toBeLessThanOrEqual(MAX_JSONB_TEXT_BYTES);
    expect(boundedJsonSchema.safeParse(zeros).success).toBe(true);
  }, 11_000);

  it('measures the jsonb text form too: small compact JSON with huge printed numbers is refused', () => {
    // 1e300 is 6 compact bytes but 301 bytes of jsonb text (probe, docs/results/m1b2a-probes.txt).
    const fits = Array<number>(5190).fill(1e300); // 1,572,570 text bytes
    const over = Array<number>(5191).fill(1e300); // 1,572,873 text bytes: 9 over
    expect(jsonbTextBytes(fits)).toBe(1_572_570);
    expect(jsonbTextBytes(over)).toBe(1_572_873);
    expect(boundedJsonSchema.safeParse(fits).success).toBe(true);
    const result = boundedJsonSchema.safeParse(over);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain('jsonb text form');
  });
});

describe('gatePolicySchema', () => {
  it('defaults to schema_version 1 and neutral', () => {
    expect(gatePolicySchema.parse({})).toEqual({ schema_version: 1, on_inconclusive: 'neutral' });
  });
  it('accepts block and rejects unknown values and unknown keys (M5 fields do not exist yet)', () => {
    expect(gatePolicySchema.parse({ on_inconclusive: 'block' }).on_inconclusive).toBe('block');
    expect(gatePolicySchema.safeParse({ on_inconclusive: 'pass' }).success).toBe(false);
    expect(gatePolicySchema.safeParse({ tolerance: 0.1 }).success).toBe(false);
    expect(gatePolicySchema.safeParse({ schema_version: 2 }).success).toBe(false);
  });
});

describe('caseCheckSchema', () => {
  it('defaults params to {} and requires name and kind', () => {
    expect(caseCheckSchema.parse({ name: 'exact', kind: 'exact_match' })).toEqual({
      name: 'exact',
      kind: 'exact_match',
      params: {},
    });
    expect(caseCheckSchema.safeParse({ name: '', kind: 'k' }).success).toBe(false);
    expect(caseCheckSchema.safeParse({ kind: 'k' }).success).toBe(false);
    expect(caseCheckSchema.safeParse({ name: 'a', kind: 'k', extra: 1 }).success).toBe(false);
  });
});

describe('tagsSchema', () => {
  it('sorts and de-duplicates', () => {
    expect(tagsSchema.parse(['b', 'a', 'b'])).toEqual(['a', 'b']);
  });
  it('rejects empty, oversized and too many tags', () => {
    expect(tagsSchema.safeParse(['']).success).toBe(false);
    expect(tagsSchema.safeParse(['x'.repeat(65)]).success).toBe(false);
    expect(
      tagsSchema.safeParse(Array.from({ length: 33 }, (_, i) => `t${String(i)}`)).success,
    ).toBe(false);
  });
});

describe('agentConfigSchema', () => {
  it('defaults params and tools; requires prompt and model; rejects unknown keys', () => {
    expect(agentConfigSchema.parse({ prompt: 'p', model: 'm-1' })).toEqual({
      prompt: 'p',
      model: 'm-1',
      params: {},
      tools: [],
    });
    expect(agentConfigSchema.safeParse({ prompt: 'p' }).success).toBe(false);
    expect(agentConfigSchema.safeParse({ prompt: 'p', model: 'm', temprature: 0 }).success).toBe(
      false,
    );
  });
});

describe('well-formed text is enforced wherever a string can reach the database', () => {
  const NUL = 'a\u0000b';
  const LONE = 'a\uD800b';

  it.each([
    ['NUL', NUL],
    ['a lone surrogate', LONE],
  ])('boundedJsonSchema rejects %s in a value, a nested value and a key', (_n, bad) => {
    expect(boundedJsonSchema.safeParse(bad).success).toBe(false);
    expect(boundedJsonSchema.safeParse({ k: [{ deep: bad }] }).success).toBe(false);
    expect(boundedJsonSchema.safeParse({ [bad]: 1 }).success).toBe(false);
  });

  it('boundedJsonSchema still accepts hostile-but-legal text', () => {
    const legal = { q: "'; DROP TABLE x; --", [String.raw`\u0000`]: 'a\u{1F600}', '': '' };
    expect(boundedJsonSchema.safeParse(legal).success).toBe(true);
  });

  it.each([
    ['NUL', NUL],
    ['a lone surrogate', LONE],
  ])('tags, check specs and agent config reject %s', (_n, bad) => {
    expect(tagsSchema.safeParse([bad]).success).toBe(false);
    expect(caseCheckSchema.safeParse({ name: bad, kind: 'exact_match' }).success).toBe(false);
    expect(caseCheckSchema.safeParse({ name: 'n', kind: bad }).success).toBe(false);
    expect(agentConfigSchema.safeParse({ prompt: bad, model: 'm' }).success).toBe(false);
    expect(agentConfigSchema.safeParse({ prompt: 'p', model: bad }).success).toBe(false);
    expect(
      agentConfigSchema.safeParse({ prompt: 'p', model: 'm', tools: [{ name: bad }] }).success,
    ).toBe(false);
  });
});
