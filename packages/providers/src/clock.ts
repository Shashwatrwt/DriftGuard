/**
 * The only time source of the package. Mode wrappers and stores receive a `Clock`, so tests inject a fixed one and
 * replay never depends on the wall clock. This file is the one place the lint boundary lets read the real clock.
 */
export interface Clock {
  /** ISO-8601 UTC instant, recorded as `recordedAt`. */
  nowIso(): string;
  /** Monotonic milliseconds, for measuring how long a call took. */
  monotonicMs(): number;
}

export const systemClock: Clock = {
  nowIso: () => new Date().toISOString(),
  monotonicMs: () => performance.now(),
};
