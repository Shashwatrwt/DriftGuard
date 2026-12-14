import { describe, expect, it } from 'vitest';

import { assertNever } from './never.js';

type Shape = { kind: 'circle' } | { kind: 'square' };

function describeShape(shape: Shape): string {
  switch (shape.kind) {
    case 'circle':
      return 'round';
    case 'square':
      return 'boxy';
    default:
      return assertNever(shape);
  }
}

describe('assertNever', () => {
  it('lets an exhaustive switch return normally', () => {
    expect(describeShape({ kind: 'circle' })).toBe('round');
    expect(describeShape({ kind: 'square' })).toBe('boxy');
  });

  it('throws on a value that slipped past the type system (negative case)', () => {
    const untrusted = JSON.parse('{"kind":"triangle"}') as Shape;
    expect(() => describeShape(untrusted)).toThrow(/triangle/);
  });

  it('uses a custom message when given', () => {
    expect(() => assertNever('x' as never, 'boom')).toThrow('boom');
  });
});
