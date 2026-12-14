import { describe, expect, it } from 'vitest';

import { err, ok, unwrap } from './result.js';
import type { Result } from './result.js';

describe('Result', () => {
  it('ok() wraps a value', () => {
    expect(ok(42)).toEqual({ ok: true, value: 42 });
  });

  it('err() wraps an error', () => {
    expect(err('bad')).toEqual({ ok: false, error: 'bad' });
  });

  it('unwrap returns the value of an Ok', () => {
    const result: Result<number, string> = ok(7);
    expect(unwrap(result)).toBe(7);
  });

  it('unwrap throws on an Err (negative case)', () => {
    const result: Result<number, string> = err('nope');
    expect(() => unwrap(result)).toThrow(/nope/);
  });
});
