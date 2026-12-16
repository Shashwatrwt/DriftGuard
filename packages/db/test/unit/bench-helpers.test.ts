import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { makeRng, sqlUnit, sqlUuidV7, uuidv7From } from '../../bench/ids.js';
import { must } from '../../bench/must.js';
import { percentile, summarize } from '../../bench/stats.js';
import { TIERS, attemptsOf, expectedCounts, resultsOf } from '../../bench/tiers.js';

/** Pure helpers of the benchmark. No Docker, no database. */

describe('percentile (nearest rank)', () => {
  const xs = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100
  it('matches the nearest-rank definition', () => {
    expect(percentile(xs, 50)).toBe(50);
    expect(percentile(xs, 95)).toBe(95);
    expect(percentile(xs, 99)).toBe(99);
    expect(percentile(xs, 100)).toBe(100);
  });
  it('does not depend on input order and handles tiny samples', () => {
    expect(percentile([3, 1, 2], 50)).toBe(2);
    expect(percentile([7], 95)).toBe(7);
    expect(summarize([5, 1, 3])).toMatchObject({ n: 3, min: 1, p50: 3, max: 5 });
  });
  it('rejects an empty sample and a bad p', () => {
    expect(() => percentile([], 50)).toThrow(RangeError);
    expect(() => percentile([1], 0)).toThrow(RangeError);
    expect(() => percentile([1], 101)).toThrow(RangeError);
  });
});

describe('tier arithmetic equals docs/results/m1-tier-arithmetic.txt', () => {
  // The unit-test task lists this file in packages/db/turbo.json `inputs`, so editing it invalidates the Turbo cache.
  const file = readFileSync(
    fileURLToPath(new URL('../../../../docs/results/m1-tier-arithmetic.txt', import.meta.url)),
    'utf8',
  );
  const line = (tier: string): Record<string, number> => {
    const m = new RegExp(`^${tier}: (.*)$`, 'm').exec(file);
    if (m === null) throw new Error(`no ${tier} line in the arithmetic file`);
    return Object.fromEntries(
      (m[1] ?? '').split(' ').map((kv) => {
        const [k, v] = kv.split('=');
        return [must(k, 'key'), Number(v)];
      }),
    );
  };
  for (const name of ['S', 'M', 'L'] as const) {
    it(`tier ${name}`, () => {
      const rec = line(name);
      const t = TIERS[name];
      expect(t.large).toMatchObject({
        cases: rec.cases,
        repeats: rec.repeats,
        checks: rec.checks,
        runs: rec.runs,
      });
      expect(attemptsOf(t.large)).toBe(rec.attempts);
      expect(resultsOf(t.large)).toBe(rec.results);
    });
  }
  it('small orgs: 50 x 3 x 3 x 10 = 4,500 results each, 90,000 in all', () => {
    const t = TIERS.M;
    expect(resultsOf(t.small)).toBe(4_500);
    expect(resultsOf(t.small) * t.small.orgs).toBe(90_000);
  });
  it('the runs-heavy supplement is added on top, and reported separately', () => {
    const e = expectedCounts(TIERS.M);
    expect(e.largeResults).toBe(5_000_000);
    expect(e.tinyAttempts).toBe(20_000);
    expect(e.tinyResults).toBe(20_000);
    expect(e.totalResults).toBe(5_000_000 + 90_000 + 20_000);
    expect(e.totalAttempts).toBe(1_000_000 + 30_000 + 20_000);
    expect(e.largeProjectRuns).toBe(20_200);
  });
});

describe('seeded ids', () => {
  it('the PRNG is deterministic', () => {
    const a = makeRng(42);
    const b = makeRng(42);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(makeRng(1)()).not.toBe(makeRng(2)());
  });
  it('uuidv7From has the v7 layout, passes z.uuid() and sorts by time', () => {
    const rng = makeRng(7);
    const ids = [1_000, 2_000, 3_000].map((ms) => uuidv7From(rng, Date.UTC(2026, 0, 1) + ms));
    for (const id of ids) {
      expect(z.uuid().safeParse(id).success).toBe(true);
      expect(id[14]).toBe('7');
      expect('89ab').toContain(must(id[19], 'variant char'));
    }
    expect([...ids].sort()).toEqual(ids);
  });
  it('the SQL id expression only uses built-ins and bound-free text', () => {
    const sql = sqlUuidV7('1::bigint', "'k'");
    expect(sql).toContain('::uuid');
    expect(sql).not.toMatch(/gen_random_uuid|random\(\)/); // reproducible: ids are a function of the key
    expect(sqlUnit('h', 0)).toContain('bit(28)');
    expect(() => sqlUnit('h', 4)).toThrow(RangeError);
  });
});

describe('tier L is defined but never run by default', () => {
  it('L is 10,000,000 attempts and 50,000,000 results in the large org', () => {
    expect(attemptsOf(TIERS.L.large)).toBe(10_000_000);
    expect(resultsOf(TIERS.L.large)).toBe(50_000_000);
  });
});
