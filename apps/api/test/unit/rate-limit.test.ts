import { describe, expect, it } from 'vitest';

import { SlidingLogLimiter } from '../../src/http/rate-limit.js';
import type { LimiterOptions } from '../../src/http/rate-limit.js';

/**
 * The hand-written sliding-log limiter (spec §5.3, T16, N16), tested with an injected clock so every boundary is exact.
 * No assertion reads the limiter's own state to decide what is right: expected values are computed from the window.
 */
const W = 3_600_000;

function make(over: Partial<LimiterOptions> = {}) {
  let t = 0;
  const limiter = new SlidingLogLimiter({ max: 5, windowMs: W, now: () => t, ...over });
  return {
    limiter,
    at: (ms: number): SlidingLogLimiter => {
      t = ms;
      return limiter;
    },
  };
}

describe('sliding log: the quota and the exact Retry-After', () => {
  it('allows max attempts, then denies the next with the whole seconds until the oldest one leaves', () => {
    const { limiter, at } = make();
    for (let i = 0; i < 5; i += 1) {
      expect(at(i).attempt('u'), `attempt ${String(i + 1)}`).toEqual({
        allowed: true,
        retryAfterSeconds: 0,
      });
    }
    // oldest stamp is t=0, so it leaves at t=W; at t=10 that is 3_599_990 ms = ceil -> 3600 s
    expect(at(10).attempt('u')).toEqual({ allowed: false, retryAfterSeconds: 3600 });
    expect(limiter.check('u')).toEqual({ allowed: false, retryAfterSeconds: 3600 });
  });

  it('boundary: denied one millisecond before the oldest attempt leaves (Retry-After 1), allowed at the instant it does', () => {
    const { at } = make();
    for (let i = 0; i < 5; i += 1) at(1000).attempt('u');
    expect(at(1000 + W - 1).attempt('u')).toEqual({ allowed: false, retryAfterSeconds: 1 });
    expect(at(1000 + W).attempt('u')).toEqual({ allowed: true, retryAfterSeconds: 0 });
  });

  it('is a SLIDING window, not a fixed one: 5 attempts at W-1 ms are still denied at W+1 ms', () => {
    const { at } = make();
    for (let i = 0; i < 5; i += 1) at(W - 1).attempt('u');
    // A fixed window that started at 0 would have reset at W and allowed this.
    expect(at(W + 1).attempt('u').allowed).toBe(false);
  });

  it('sliding: one attempt at 0 and four at W-1 free exactly ONE slot at W', () => {
    const { at } = make();
    at(0).attempt('u');
    for (let i = 0; i < 4; i += 1) at(W - 1).attempt('u');
    expect(at(W).attempt('u').allowed).toBe(true);
    expect(at(W).attempt('u').allowed).toBe(false);
  });

  it('a denied attempt is NOT recorded: hammering does not extend the lockout', () => {
    const { at } = make();
    for (let i = 0; i < 5; i += 1) at(0).attempt('u');
    for (let t = 1000; t < W; t += 60_000) expect(at(t).attempt('u').allowed).toBe(false);
    // The whole quota is back at W, whatever was sent meanwhile.
    for (let i = 0; i < 5; i += 1)
      expect(at(W).attempt('u').allowed, `slot ${String(i)}`).toBe(true);
    expect(at(W).attempt('u').allowed).toBe(false);
  });

  it('window reset: after a full window the user has the whole quota again', () => {
    const { at } = make();
    for (let i = 0; i < 5; i += 1) at(0).attempt('u');
    expect(at(1).attempt('u').allowed).toBe(false);
    for (let i = 0; i < 5; i += 1) expect(at(W + 5).attempt('u').allowed).toBe(true);
    expect(at(W + 6).attempt('u').allowed).toBe(false);
  });

  it('check() never records; attempt() is check then record in one synchronous call', () => {
    const { limiter, at } = make({ max: 2 });
    at(0);
    for (let i = 0; i < 10; i += 1) expect(limiter.check('u').allowed).toBe(true);
    expect(limiter.stats().size).toBe(0);
    expect(limiter.attempt('u').allowed).toBe(true);
    expect(limiter.attempt('u').allowed).toBe(true);
    expect(limiter.attempt('u').allowed).toBe(false);
  });
});

describe('per-key isolation', () => {
  it('one key at its limit does not affect another', () => {
    const { at } = make();
    for (let i = 0; i < 5; i += 1) at(0).attempt('alice');
    expect(at(1).attempt('alice').allowed).toBe(false);
    for (let i = 0; i < 5; i += 1) expect(at(1).attempt('bob').allowed).toBe(true);
    expect(at(2).attempt('bob').allowed).toBe(false);
  });

  it('keys that differ only in case or whitespace are different keys (no normalisation)', () => {
    const { at } = make({ max: 1 });
    expect(at(0).attempt('u').allowed).toBe(true);
    expect(at(0).attempt('U').allowed).toBe(true);
    expect(at(0).attempt('u ').allowed).toBe(true);
    expect(at(0).attempt('u').allowed).toBe(false);
  });
});

describe('bounded memory: eviction at an injected bound (maxKeys 3), countable', () => {
  it('expired keys go first: only the expired key is evicted, live keys keep their counts', () => {
    const { limiter, at } = make({ max: 1, maxKeys: 3 });
    at(0).attempt('a');
    at(W / 2).attempt('b');
    at(W / 2 + 1).attempt('c');
    expect(limiter.stats()).toEqual({ size: 3, expiredEvictions: 0, liveEvictions: 0 });
    // d arrives at W+1: a (recorded at 0) has expired, b and c have not.
    expect(at(W + 1).attempt('d').allowed).toBe(true);
    expect(limiter.stats()).toEqual({ size: 3, expiredEvictions: 1, liveEvictions: 0 });
    expect(limiter.check('b').allowed, 'b keeps its count').toBe(false);
    expect(limiter.check('c').allowed, 'c keeps its count').toBe(false);
    expect(limiter.check('d').allowed, 'd was recorded').toBe(false);
  });

  it('then the least recently RECORDED live key: a denied attempt does not refresh a key', () => {
    const { limiter, at } = make({ max: 1, maxKeys: 3 });
    at(1).attempt('a');
    at(2).attempt('b');
    at(3).attempt('c');
    // a is denied (already at its limit). If a denial refreshed it, b would be the oldest below.
    expect(at(4).attempt('a').allowed).toBe(false);
    expect(at(5).attempt('d').allowed).toBe(true);
    expect(limiter.stats()).toEqual({ size: 3, expiredEvictions: 0, liveEvictions: 1 });
    expect(limiter.check('a').allowed, 'a was evicted and starts fresh').toBe(true);
    expect(limiter.check('b').allowed, 'b is still limited').toBe(false);
    expect(limiter.check('c').allowed, 'c is still limited').toBe(false);
    expect(limiter.check('d').allowed, 'd is limited').toBe(false);
    // check() recorded nothing and evicted nothing.
    expect(limiter.stats()).toEqual({ size: 3, expiredEvictions: 0, liveEvictions: 1 });
  });

  it('a recorded hit moves its key to the back: the OTHER key is evicted', () => {
    const { limiter, at } = make({ max: 2, maxKeys: 2 });
    at(1).attempt('a');
    at(2).attempt('b');
    at(3).attempt('a'); // recorded: a is now the most recently recorded
    at(4).attempt('d');
    expect(limiter.stats()).toEqual({ size: 2, expiredEvictions: 0, liveEvictions: 1 });
    expect(limiter.check('b').allowed, 'b was evicted').toBe(true);
    // a has two stamps (max 2): still limited, so it survived.
    expect(limiter.check('a').allowed, 'a survived with both stamps').toBe(false);
  });

  it('size never exceeds maxKeys over 10x the keys, and the counters account for every key that left', () => {
    const { limiter, at } = make({ max: 1, maxKeys: 3 });
    for (let i = 0; i < 30; i += 1) {
      at(i).attempt(`u${String(i)}`);
      expect(limiter.stats().size).toBeLessThanOrEqual(3);
    }
    let s = limiter.stats();
    expect(s.size).toBe(3);
    expect(s.expiredEvictions + s.liveEvictions).toBe(30 - 3);
    expect(s.liveEvictions).toBe(27);
    // A second phase after the window: the old keys have expired, so they leave as expired, not live.
    for (let i = 0; i < 6; i += 1) {
      at(W + 1000 + i).attempt(`v${String(i)}`);
      expect(limiter.stats().size).toBeLessThanOrEqual(3);
    }
    s = limiter.stats();
    // Worked by hand: v0 arrives at the bound and drops the three expired keys u27..u29 (3 expired); v3, v4, v5 each
    // arrive at a full map of live keys and drop v0, v1, v2 (3 more live evictions): 27 + 3 live, 3 expired.
    expect(s.expiredEvictions).toBe(3);
    expect(s.liveEvictions).toBe(30);
    expect(s.expiredEvictions + s.liveEvictions).toBe(36 - 3);
  });

  it('the default bound is 10 000 keys', () => {
    const { limiter, at } = make({ max: 1 });
    for (let i = 0; i < 10_001; i += 1) at(i).attempt(`k${String(i)}`);
    expect(limiter.stats().size).toBe(10_000);
    expect(limiter.stats().liveEvictions).toBe(1);
  });
});

describe('construction', () => {
  it.each([
    ['max 0', { max: 0 }],
    ['max fractional', { max: 1.5 }],
    ['max negative', { max: -1 }],
    ['max NaN', { max: Number.NaN }],
    ['windowMs 0', { windowMs: 0 }],
    ['windowMs fractional', { windowMs: 1000.5 }],
    ['maxKeys 0', { maxKeys: 0 }],
    ['maxKeys fractional', { maxKeys: 2.5 }],
  ])('rejects %s', (_name, over) => {
    expect(() => new SlidingLogLimiter({ max: 5, windowMs: W, ...over })).toThrow(/rate limiter/i);
  });

  it('uses the real monotonic clock when none is injected', () => {
    const limiter = new SlidingLogLimiter({ max: 1, windowMs: W });
    expect(limiter.attempt('u').allowed).toBe(true);
    const second = limiter.attempt('u');
    expect(second.allowed).toBe(false);
    expect(second.retryAfterSeconds).toBeGreaterThanOrEqual(3599);
    expect(second.retryAfterSeconds).toBeLessThanOrEqual(3600);
  });
});
