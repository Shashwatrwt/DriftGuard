import { canonicalJson, sha256Hex } from '@driftguard/core';

export const ENGINE_VERSION = 'stats-0.1.0';

export interface SeedCase {
  caseId: string;
  repeatsBaseline: number;
  repeatsCandidate: number;
}

/**
 * The bootstrap seed (spec §8.2): SHA-256 of the canonical JSON of the engine version, the method, B, and the cases
 * sorted by id, each as `[caseId, min(r_b, r_c), max(r_b, r_c)]`.
 *
 * It does NOT contain any score. Postgres `avg(double precision)` can differ in the last bit with the summation
 * order, and a score-dependent seed would then reseed the bootstrap and could flip a borderline verdict on a CI
 * rerun. Repeat counts are integers, so the hash is stable. The sorted pair makes the seed symmetric under a swap of
 * baseline and candidate. The caller passes cases already sorted by id (`prepare` does).
 */
export function deriveSeedHex(method: string, B: number, sortedCases: readonly SeedCase[]): string {
  return sha256Hex(
    canonicalJson({
      engine: ENGINE_VERSION,
      method,
      B,
      cases: sortedCases.map((c) => [
        c.caseId,
        Math.min(c.repeatsBaseline, c.repeatsCandidate),
        Math.max(c.repeatsBaseline, c.repeatsCandidate),
      ]),
    }),
  );
}

/** Seed for an independent bootstrap stream (harness check V4 only; not reachable from the public API). */
export function saltSeedHex(seedHex: string, salt: string): string {
  return sha256Hex(canonicalJson({ seed: seedHex, salt }));
}
