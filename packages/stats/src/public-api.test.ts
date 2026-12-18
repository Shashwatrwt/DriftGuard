import { describe, expect, it } from 'vitest';

import * as api from './index.js';
import { fromDifferences, randomDifferences, run } from './test-helpers.js';

describe('public API surface', () => {
  it('exports exactly these runtime names (no seed override, no internals)', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'ALPHA',
        'CLASS_CONFIG',
        'DEFAULT_TARGET_POWER',
        'ENGINE_VERSION',
        'MAX_CASES',
        'NONZERO_TOLERANCE',
        'VALIDATED_RANGE',
        'analyze',
        'casesNeeded',
        'combine',
        'pairedInputSchema',
      ].sort(),
    );
  });
  it('analyze ignores an attempt to smuggle in a seed or other internal option', () => {
    const input = fromDifferences(randomDifferences(30, 'ab'.repeat(32), -0.1, 0.1), 0.05);
    const clean = run(input, { method: 'bca' });
    const smuggled = run(input, {
      method: 'bca',
      seedHexOverride: 'cd'.repeat(32),
      B: 10,
      nMin: 1,
      m: 0,
    } as never);
    expect(smuggled).toStrictEqual(clean);
  });
});
