export interface RateLimitPolicy {
  /** Attempts allowed inside any rolling window. */
  readonly max: number;
  /** Window length in milliseconds. */
  readonly windowMs: number;
}

export interface LimiterOptions extends RateLimitPolicy {
  /** Upper bound on distinct keys held in memory (default 10 000). */
  readonly maxKeys?: number;
  /** Monotonic milliseconds (default `performance.now`: a wall-clock step cannot stretch or shrink a window). Injected by tests. */
  readonly now?: () => number;
}

export interface Decision {
  readonly allowed: boolean;
  /** 0 when allowed; otherwise whole seconds (>= 1) until a slot frees up. */
  readonly retryAfterSeconds: number;
}

export interface LimiterStats {
  /** Keys currently held. Never exceeds `maxKeys`. */
  readonly size: number;
  /** Keys dropped at the bound because every attempt of theirs had left the window (nothing was lost). */
  readonly expiredEvictions: number;
  /** Keys dropped at the bound while still inside their window: that user's count restarted (fail-open for one user). */
  readonly liveEvictions: number;
}

export const DEFAULT_MAX_KEYS = 10_000;

const ALLOWED: Decision = Object.freeze({ allowed: true, retryAfterSeconds: 0 });

function positiveInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`rate limiter: ${name} must be a safe integer >= 1`);
  }
}

/**
 * A sliding-log limiter: it keeps at most `max` timestamps per key, so no more than `max` attempts are ever counted in
 * any rolling `windowMs`, and the reported wait is exact (not a fixed-window approximation: a fixed window lets
 * 2 x max through around a boundary).
 *
 * `attempt()` is `check()` then `record()` in ONE synchronous call: there is no await between them, so concurrent requests
 * cannot both pass the check before either is charged. A denied attempt is NOT recorded: hammering does not extend a lockout.
 *
 * Memory is bounded by `maxKeys` x `max` numbers. The `Map` keeps insertion order, and a recorded hit re-inserts its
 * key, so the order is "least recently recorded first". When a NEW key arrives at the bound: (1) expired keys at the
 * front are dropped (nothing is lost); (2) if the map is still full, the least recently recorded LIVE key is dropped
 * and `liveEvictions` counts it. A live eviction is a fail-open for that one user (their count restarts): to force one
 * the caller needs `maxKeys` other active keys, which already buy `max x maxKeys` attempts directly.
 *
 * State is per instance and per process: N processes allow N x max, and a restart resets everything.
 */
export class SlidingLogLimiter {
  private readonly entries = new Map<string, number[]>();
  private readonly now: () => number;
  private readonly maxKeys: number;
  private expiredEvictions = 0;
  private liveEvictions = 0;

  constructor(readonly options: LimiterOptions) {
    positiveInteger('max', options.max);
    positiveInteger('windowMs', options.windowMs);
    this.maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
    positiveInteger('maxKeys', this.maxKeys);
    this.now = options.now ?? (() => performance.now());
  }

  /** Would this key be allowed now? Records nothing and evicts nothing. */
  check(key: string): Decision {
    const stamps = this.entries.get(key);
    if (stamps === undefined) return ALLOWED;
    const { max, windowMs } = this.options;
    const now = this.now();
    const live = stamps.filter((t) => now - t < windowMs);
    if (live.length < max) return ALLOWED;
    // The slot frees when the (live.length - max + 1)-th oldest attempt leaves; with attempt() that is the oldest.
    const blocking = live[live.length - max];
    const waitMs = blocking === undefined ? windowMs : blocking + windowMs - now;
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
  }

  /** Counts one attempt for this key (making room first if the key is new and the map is full). */
  record(key: string): void {
    const { max, windowMs } = this.options;
    const now = this.now();
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.entries.delete(key); // re-inserted below: the key becomes the most recently recorded
      const live = existing.filter((t) => now - t < windowMs);
      live.push(now);
      while (live.length > max) live.shift(); // per-key bound, even if a caller records without checking
      this.entries.set(key, live);
      return;
    }
    if (this.entries.size >= this.maxKeys) this.makeRoom(now);
    this.entries.set(key, [now]);
  }

  /** Check and charge in one synchronous step. */
  attempt(key: string): Decision {
    const decision = this.check(key);
    if (decision.allowed) this.record(key);
    return decision;
  }

  stats(): LimiterStats {
    return {
      size: this.entries.size,
      expiredEvictions: this.expiredEvictions,
      liveEvictions: this.liveEvictions,
    };
  }

  private makeRoom(now: number): void {
    const { windowMs } = this.options;
    for (const [key, stamps] of this.entries) {
      const newest = stamps[stamps.length - 1];
      // The front is the least recently recorded key: once it is live, every later key is live too.
      if (newest !== undefined && now - newest < windowMs) break;
      this.entries.delete(key);
      this.expiredEvictions += 1;
    }
    if (this.entries.size >= this.maxKeys) {
      const oldest = this.entries.keys().next();
      if (oldest.done !== true) {
        this.entries.delete(oldest.value);
        this.liveEvictions += 1;
      }
    }
  }
}
