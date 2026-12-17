/**
 * xoshiro128** 1.1 (Blackman and Vigna 2018, public domain). 128-bit state, 32-bit output. Test vectors come
 * from the reference C code (see rng.test.ts). Deterministic by construction: all state is explicit.
 */

export type RngState = readonly [number, number, number, number];

/** Replaces the (invalid) all-zero state. Fixed constants: the first fractional bits of π and e. */
export const FALLBACK_STATE: RngState = [0x243f6a88, 0x85a308d3, 0xb7e15162, 0x8aed2a6a];

/** The first 16 bytes of a hex digest as four big-endian 32-bit words. */
export function stateFromHex(hex: string): RngState {
  if (!/^[0-9a-f]{32,}$/.test(hex))
    throw new RangeError('stateFromHex: need at least 32 lowercase hex digits');
  const words: [number, number, number, number] = [
    Number.parseInt(hex.slice(0, 8), 16) >>> 0,
    Number.parseInt(hex.slice(8, 16), 16) >>> 0,
    Number.parseInt(hex.slice(16, 24), 16) >>> 0,
    Number.parseInt(hex.slice(24, 32), 16) >>> 0,
  ];
  return words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0
    ? FALLBACK_STATE
    : words;
}

export class Xoshiro128 {
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;

  constructor(state: RngState) {
    this.s0 = state[0] | 0;
    this.s1 = state[1] | 0;
    this.s2 = state[2] | 0;
    this.s3 = state[3] | 0;
    if (this.s0 === 0 && this.s1 === 0 && this.s2 === 0 && this.s3 === 0) {
      throw new RangeError('Xoshiro128: the all-zero state is invalid');
    }
  }

  static fromHex(hex: string): Xoshiro128 {
    return new Xoshiro128(stateFromHex(hex));
  }

  /** Next 32-bit unsigned integer. */
  nextU32(): number {
    const s1 = this.s1;
    let r = Math.imul(s1, 5);
    r = (r << 7) | (r >>> 25);
    const result = Math.imul(r, 9);
    const t = s1 << 9;
    this.s2 ^= this.s0;
    this.s3 ^= s1;
    this.s1 ^= this.s2;
    this.s0 ^= this.s3;
    this.s2 ^= t;
    this.s3 = (this.s3 << 11) | (this.s3 >>> 21);
    return result >>> 0;
  }

  /** Uniform integer in [0, n) by rejection sampling (no modulo bias). 1 ≤ n ≤ 2³². */
  nextBelow(n: number): number {
    if (!Number.isInteger(n) || n < 1 || n > 4294967296)
      throw new RangeError('nextBelow: bad bound');
    const limit = 4294967296 - (4294967296 % n);
    for (;;) {
      const x = this.nextU32();
      if (x < limit) return x % n;
    }
  }

  /** Uniform double in [0, 1) with 53 random bits. */
  nextFloat(): number {
    const a = this.nextU32() >>> 5;
    const b = this.nextU32() >>> 6;
    return (a * 67108864 + b) / 9007199254740992;
  }

  /** The state, for tests. */
  state(): RngState {
    return [this.s0 >>> 0, this.s1 >>> 0, this.s2 >>> 0, this.s3 >>> 0];
  }
}
