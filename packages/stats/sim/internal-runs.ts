/**
 * The ONLY simulation file that touches engine internals with a non-production configuration: harness check V4
 * (independently salted bootstrap seed) and group G8 (B = 20,000). A test asserts that no other sim file imports
 * `analyzeInternal` or mentions `seedHexOverride` (hypotheses V2). Everything else uses the public `analyze`.
 */
import { unwrap } from '@driftguard/core';

import { analyzeInternal, saltSeedHex } from '../src/internal.js';
import type { ItemAnalysis } from '../src/index.js';

/** BCa with a seed derived from the production seed and a salt: an independent bootstrap stream on the same data. */
export function bcaSalted(input: unknown, productionSeed: string, salt: string): ItemAnalysis {
  return unwrap(
    analyzeInternal(input, { method: 'bca', seedHexOverride: saltSeedHex(productionSeed, salt) }),
  );
}

/** BCa with an explicit number of resamples (the production seed derivation includes B, so the stream differs). */
export function bcaWithB(input: unknown, B: number): ItemAnalysis {
  return unwrap(analyzeInternal(input, { method: 'bca', B }));
}
