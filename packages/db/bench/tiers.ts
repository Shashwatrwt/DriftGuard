/**
 * Tier shapes (spec §9.1). results = cases x repeats x checks x runs; attempts = cases x repeats x runs.
 * The arithmetic is pinned against docs/results/m1-tier-arithmetic.txt by a unit test.
 */
export type TierName = 'XS' | 'S' | 'M' | 'L';

export interface OrgShape {
  cases: number;
  repeats: number;
  checks: number;
  runs: number;
}

export interface Tier {
  name: TierName;
  large: OrgShape;
  small: OrgShape & { orgs: number };
  /** Runs-heavy supplement in the large org's project: N runs of 1 case x 1 repeat x 1 check. */
  tinyRuns: number;
}

export const TIERS: Readonly<Record<TierName, Tier>> = {
  // XS exists only for the CI smoke test of the seeder (not in the spec).
  XS: {
    name: 'XS',
    large: { cases: 10, repeats: 2, checks: 2, runs: 4 },
    small: { orgs: 2, cases: 5, repeats: 2, checks: 2, runs: 2 },
    tinyRuns: 20,
  },
  S: {
    name: 'S',
    large: { cases: 100, repeats: 5, checks: 5, runs: 40 },
    small: { orgs: 20, cases: 50, repeats: 3, checks: 3, runs: 10 },
    tinyRuns: 2_000,
  },
  M: {
    name: 'M',
    large: { cases: 1_000, repeats: 5, checks: 5, runs: 200 },
    small: { orgs: 20, cases: 50, repeats: 3, checks: 3, runs: 10 },
    tinyRuns: 20_000,
  },
  L: {
    name: 'L',
    large: { cases: 1_000, repeats: 5, checks: 5, runs: 2_000 },
    small: { orgs: 20, cases: 50, repeats: 3, checks: 3, runs: 10 },
    tinyRuns: 200_000,
  },
};

export const attemptsOf = (s: OrgShape): number => s.cases * s.repeats * s.runs;
export const resultsOf = (s: OrgShape): number => attemptsOf(s) * s.checks;

export interface Expected {
  largeAttempts: number;
  largeResults: number;
  smallAttempts: number;
  smallResults: number;
  tinyAttempts: number;
  tinyResults: number;
  totalAttempts: number;
  totalResults: number;
  /** Runs of the large org's project: the big runs plus the tiny ones. */
  largeProjectRuns: number;
}

export function expectedCounts(t: Tier): Expected {
  const smallAttempts = attemptsOf(t.small) * t.small.orgs;
  const smallResults = resultsOf(t.small) * t.small.orgs;
  const largeAttempts = attemptsOf(t.large);
  const largeResults = resultsOf(t.large);
  return {
    largeAttempts,
    largeResults,
    smallAttempts,
    smallResults,
    tinyAttempts: t.tinyRuns,
    tinyResults: t.tinyRuns,
    totalAttempts: largeAttempts + smallAttempts + t.tinyRuns,
    totalResults: largeResults + smallResults + t.tinyRuns,
    largeProjectRuns: t.large.runs + t.tinyRuns,
  };
}

/** The check names used by every generated org (first `checks` of them). */
export const CHECK_NAMES = [
  'exact_match',
  'contains',
  'regex',
  'json_valid',
  'length_limit',
] as const;
