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
import { MAX_JSON_BYTES, MAX_JSON_DEPTH } from './json.js';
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
