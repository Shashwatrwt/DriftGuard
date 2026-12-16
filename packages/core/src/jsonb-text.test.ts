import { describe, expect, it } from 'vitest';

import type { JsonValue } from './json.js';
import { jsonbTextBytes } from './jsonb-text.js';

/**
 * Expected values marked (pg) were printed by PostgreSQL 17 (docs/results/m1b2a-probes.txt); the others follow
 * from the documented layout and are cross-checked against a real server by the parity test in packages/db.
 */
describe('jsonbTextBytes', () => {
  it('scalars', () => {
    expect(jsonbTextBytes(null)).toBe(4);
    expect(jsonbTextBytes(true)).toBe(4);
    expect(jsonbTextBytes(false)).toBe(5);
    expect(jsonbTextBytes('')).toBe(2);
    expect(jsonbTextBytes('abc')).toBe(5);
    expect(jsonbTextBytes([])).toBe(2);
    expect(jsonbTextBytes({})).toBe(2);
  });

  it('numbers are printed in full, never with an exponent', () => {
    expect(jsonbTextBytes(1e300)).toBe(301); // (pg)
    expect(jsonbTextBytes(1e-300)).toBe(302); // (pg)
    expect(jsonbTextBytes(5e-324)).toBe(326); // (pg)
    expect(jsonbTextBytes(Number.MAX_VALUE)).toBe(309); // (pg)
    expect(jsonbTextBytes(0)).toBe(1);
    expect(jsonbTextBytes(-0)).toBe(1);
    expect(jsonbTextBytes(7)).toBe(1);
    expect(jsonbTextBytes(-5)).toBe(2);
    expect(jsonbTextBytes(100)).toBe(3);
    expect(jsonbTextBytes(0.5)).toBe(3);
    expect(jsonbTextBytes(123.45)).toBe(6);
    expect(jsonbTextBytes(1e21)).toBe(22); // JSON.stringify gives 1e+21
    expect(jsonbTextBytes(1e-7)).toBe(9); // 0.0000001
    expect(jsonbTextBytes(-1.5e-7)).toBe(11); // -0.00000015
  });

  it('strings: quotes, backslashes and controls are escaped; other characters are UTF-8', () => {
    expect(jsonbTextBytes('"')).toBe(4);
    expect(jsonbTextBytes('\\')).toBe(4);
    expect(jsonbTextBytes('\n')).toBe(4);
    expect(jsonbTextBytes('\u0001')).toBe(8); // \u0001
    expect(jsonbTextBytes('\u007f')).toBe(3); // DEL is not escaped
    expect(jsonbTextBytes('é')).toBe(4);
    expect(jsonbTextBytes('€')).toBe(5);
    expect(jsonbTextBytes('😀')).toBe(6);
  });

  it('structure: ", " between members, ": " after keys', () => {
    expect(jsonbTextBytes([1, 2, 3])).toBe('[1, 2, 3]'.length);
    expect(jsonbTextBytes({ a: 1, bb: [true, null] })).toBe('{"a": 1, "bb": [true, null]}'.length);
    expect(jsonbTextBytes([[], {}, [[]]])).toBe('[[], {}, [[]]]'.length);
  });

  it('matches the sizes PostgreSQL printed for the large probe documents (pg)', () => {
    expect(jsonbTextBytes(Array<number>(100).fill(1e300))).toBe(30_300);
    expect(jsonbTextBytes(Array<number>(500_000).fill(0))).toBe(1_500_000);
    expect(jsonbTextBytes(Array<JsonValue>(300_000).fill([]))).toBe(1_200_000);
    expect(jsonbTextBytes({ s: 'x'.repeat(1_048_568) })).toBe(1_048_577);
  });

  it('is iterative: a very deep value does not overflow the stack', () => {
    let v: JsonValue = 0;
    for (let i = 0; i < 100_000; i++) v = [v];
    expect(jsonbTextBytes(v)).toBe(200_001);
  });
});
