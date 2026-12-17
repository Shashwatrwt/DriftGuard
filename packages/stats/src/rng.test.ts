import { describe, expect, it } from 'vitest';

import { bootstrapMeans } from './methods/bootstrap-bca.js';
import { FALLBACK_STATE, stateFromHex, Xoshiro128 } from './rng.js';

/*
 * Reference vectors: the official xoshiro128** 1.1 C code (https://prng.di.unimi.it/xoshiro128starstar.c, public
 * domain, downloaded 2026-12-17), with rotl() and next() compiled verbatim with gcc and driven from the states
 * below. The driver and its output are recorded in docs/results/stats-verify.txt.
 */
const vectors: { state: [number, number, number, number]; out: number[] }[] = [
  {
    state: [1, 2, 3, 4],
    out: [
      11520, 0, 5927040, 70819200, 2031721883, 1637235492, 1287239034, 3734860849, 3729100597,
      4258142804, 337829053, 2142557243,
    ],
  },
  {
    state: [0xdeadbeef, 0x01234567, 0x89abcdef, 0xfedcba98],
    out: [
      2576977298, 1162350735, 558593417, 7144843, 2523195487, 3129381430, 3688772568, 1727139565,
      2138660864, 1116707375, 170318514, 2399004742,
    ],
  },
  {
    state: [0, 1, 0, 0],
    out: [
      5760, 5760, 2949120, 14751360, 4194304000, 1509960960, 2707953460, 973085197, 2712400576,
      3105809856, 1346630642, 3694694464,
    ],
  },
];

describe('xoshiro128**', () => {
  it('reproduces the reference C output', () => {
    for (const { state, out } of vectors) {
      const rng = new Xoshiro128(state);
      expect(out.map(() => rng.nextU32())).toEqual(out);
    }
  });
  it('is still on the reference sequence after 100,000 draws', () => {
    const rng = new Xoshiro128([1, 2, 3, 4]);
    let last = 0;
    for (let i = 0; i < 100000; i++) last = rng.nextU32();
    expect(last).toBe(3017257022);
  });
  it('rejects the all-zero state, and a hex digest of zeros maps to the fixed fallback', () => {
    expect(() => new Xoshiro128([0, 0, 0, 0])).toThrow(RangeError);
    expect(stateFromHex('0'.repeat(64))).toEqual(FALLBACK_STATE);
    expect(() => Xoshiro128.fromHex('0'.repeat(64))).not.toThrow();
  });
  it('reads the state as four big-endian words of the first 16 bytes', () => {
    expect(stateFromHex('00000001000000020000000300000004ffff')).toEqual([1, 2, 3, 4]);
    expect(() => stateFromHex('xyz')).toThrow(RangeError);
  });
  it('nextBelow is uniform on a small range and never reaches the bound', () => {
    const rng = Xoshiro128.fromHex('ab'.repeat(32));
    const counts = new Array<number>(5).fill(0);
    for (let i = 0; i < 50000; i++) {
      const v = rng.nextBelow(5);
      counts[v] = (counts[v] ?? 0) + 1;
    }
    for (const c of counts) expect(Math.abs(c - 10000)).toBeLessThan(400); // ~4 SD of a binomial(50000, 0.2)
    expect(counts.reduce((a, b) => a + b, 0)).toBe(50000);
    expect(() => rng.nextBelow(0)).toThrow(RangeError);
    expect(rng.nextBelow(1)).toBe(0);
  });
  it('nextFloat is in [0, 1)', () => {
    const rng = Xoshiro128.fromHex('12'.repeat(32));
    for (let i = 0; i < 1000; i++) {
      const v = rng.nextFloat();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
  it('the inlined bootstrap loop uses exactly this generator and this rejection rule', () => {
    const d = Float64Array.from([0.5, -1, 2, 0, 0.25, 3, -0.5]);
    const seed = 'c0ffee00'.repeat(8);
    const rng = Xoshiro128.fromHex(seed);
    const expected = new Float64Array(50);
    for (let b = 0; b < 50; b++) {
      let total = 0;
      d.forEach(() => {
        total += d[rng.nextBelow(d.length)] ?? 0;
      });
      expected[b] = total / d.length;
    }
    expect(bootstrapMeans(d, 50, seed)).toEqual(expected);
  });
});
