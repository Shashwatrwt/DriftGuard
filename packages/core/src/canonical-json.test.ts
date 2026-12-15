import { describe, expect, it } from 'vitest';

import { canonicalJson } from './canonical-json.js';

describe('canonicalJson: format', () => {
  it('sorts object keys and emits no insignificant whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2], c: null } })).toBe(
      '{"a":{"c":null,"d":[1,2]},"b":1}',
    );
  });

  it('is independent of key insertion order, at every depth', () => {
    const x = { a: 1, b: { c: 2, d: 3 }, e: [{ g: 1, f: 2 }] };
    const y = { e: [{ f: 2, g: 1 }], b: { d: 3, c: 2 }, a: 1 };
    expect(canonicalJson(x)).toBe(canonicalJson(y));
  });

  it('keeps array order (order is data)', () => {
    expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]');
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });

  it('sorts keys by UTF-16 code units, like RFC 8785', () => {
    // 'Z' (0x5A) < 'a' (0x61) < 'é' (0xE9); the emoji's lead surrogate (0xD83D) sorts after 'é'.
    expect(canonicalJson({ é: 1, a: 2, Z: 3, '😀': 4 })).toBe('{"Z":3,"a":2,"é":1,"😀":4}');
  });

  it('serialises primitives like JSON', () => {
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson(true)).toBe('true');
    expect(canonicalJson('a"b\n')).toBe('"a\\"b\\n"');
    expect(canonicalJson(1e21)).toBe('1e+21');
    expect(canonicalJson(0.1)).toBe('0.1');
    expect(canonicalJson(-0)).toBe('0');
  });

  it('escapes lone surrogates so the output is always well-formed', () => {
    expect(canonicalJson('\ud800')).toBe('"\\ud800"');
  });

  it('distinguishes a missing key from null', () => {
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: 1, b: null }));
  });
});

describe('canonicalJson: rejects values that have no canonical JSON form', () => {
  it.each([
    ['undefined', undefined],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['bigint', 1n],
    ['function', () => 1],
    ['symbol', Symbol('x')],
    ['Date', new Date(0)],
    ['Map', new Map()],
    [
      'class instance',
      new (class Foo {
        x = 1;
      })(),
    ],
  ])('top-level %s', (_name, value) => {
    expect(() => canonicalJson(value)).toThrow(TypeError);
  });

  it('nested undefined (an omitted key would silently change the hash)', () => {
    expect(() => canonicalJson({ a: undefined })).toThrow(TypeError);
    expect(() => canonicalJson([undefined])).toThrow(TypeError);
  });

  it('cycles', () => {
    const o: Record<string, unknown> = {};
    o.self = o;
    expect(() => canonicalJson(o)).toThrow(TypeError);
  });

  it('accepts a shared (non-cyclic) reference', () => {
    const shared = { x: 1 };
    expect(canonicalJson({ a: shared, b: shared })).toBe('{"a":{"x":1},"b":{"x":1}}');
  });
});
