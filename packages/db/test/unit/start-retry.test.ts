import { describe, expect, it } from 'vitest';

import { classifyStartError, startWithRetry } from '../harness/start-retry.js';
import type { StartAttempt } from '../harness/start-retry.js';

/** The retry mechanism only: a fake start function, a fake clock, no Docker, no sleeps. */

const HOST_PORT = 'Port 32784 not bound after 30000ms';
const INTERNAL_PORT = 'Port 5432/tcp not bound after 30000ms';
const HEALTH = 'Health check not healthy after 30000ms';

/** A clock the test drives: `advance(ms)` is the only thing that moves time. */
function fakeClock(): { now: () => number; advance: (ms: number) => void } {
  let t = 1_000_000;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
}

describe('classifyStartError (U7)', () => {
  it.each([
    [HOST_PORT, 'host-port'],
    ['Port 1 not bound after 1ms', 'host-port'],
    [INTERNAL_PORT, 'internal-port'],
    ['Port 5432/udp not bound after 120000ms', 'internal-port'],
    [HEALTH, 'health-check'],
  ])('%s -> %s', (message, kind) => {
    expect(classifyStartError(new Error(message))).toBe(kind);
  });

  it.each([
    ['Health check failed: unhealthy'],
    ['connect ENOENT /var/run/docker.sock'],
    ['(HTTP code 404) no such container - No such image: postgres:17-alpine'],
    ['Port 32784 not bound after 30000ms (and more text)'],
    ['prefix Port 32784 not bound after 30000ms'],
    ['Port abc not bound after 30000ms'],
    ['Port 32784 not bound after 30000'],
    ['Port 32784 not bound after 30000ms\nsecond line'],
    ['health check not healthy after 30000ms'],
    ['Composite wait strategy not successful after 30000ms'],
    [''],
  ])('is not retryable: %j', (message) => {
    expect(classifyStartError(new Error(message))).toBeUndefined();
  });

  it('only Error instances are classified, never a bare string or object', () => {
    expect(classifyStartError(HOST_PORT)).toBeUndefined();
    expect(classifyStartError({ message: HOST_PORT })).toBeUndefined();
    expect(classifyStartError(undefined)).toBeUndefined();
    expect(classifyStartError(null)).toBeUndefined();
  });
});

describe('startWithRetry', () => {
  it('(U1) a port-not-bound failure on attempt 1, then success: retried once and logged with the matched kind', async () => {
    const clock = fakeClock();
    const lines: string[] = [];
    const seen: StartAttempt[] = [];
    const result = await startWithRetry(
      (a) => {
        seen.push(a);
        clock.advance(30_000);
        return a.n === 1 ? Promise.reject(new Error(HOST_PORT)) : Promise.resolve('container');
      },
      {
        attempts: 3,
        timeoutMs: 30_000,
        log: (l) => lines.push(l),
        cleanup: () => Promise.resolve('none'),
        now: clock.now,
      },
    );
    expect(result).toEqual({ value: 'container', attempts: 2 });
    expect(seen.map((a) => a.n)).toEqual([1, 2]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(
      `[global-setup] container start attempt 1/3 failed after 30000 ms [host-port timeout]: ${HOST_PORT}; leftover container: none; retrying`,
    );
  });

  it('(U1b) first-try success: attempts 1, no cleanup, no log', async () => {
    const lines: string[] = [];
    let cleanups = 0;
    const result = await startWithRetry(() => Promise.resolve(42), {
      attempts: 3,
      timeoutMs: 30_000,
      log: (l) => lines.push(l),
      cleanup: () => {
        cleanups++;
        return Promise.resolve('none');
      },
    });
    expect(result).toEqual({ value: 42, attempts: 1 });
    expect(cleanups).toBe(0);
    expect(lines).toEqual([]);
  });

  it('(U2) a failed attempt is cleaned up before the next one starts', async () => {
    const events: string[] = [];
    await startWithRetry(
      (a) => {
        events.push(`start ${String(a.n)}`);
        return a.n === 1 ? Promise.reject(new Error(HEALTH)) : Promise.resolve('ok');
      },
      {
        attempts: 3,
        timeoutMs: 30_000,
        log: () => undefined,
        cleanup: (a) => {
          events.push(`cleanup ${String(a.n)}`);
          return Promise.resolve('removed');
        },
      },
    );
    expect(events).toEqual(['start 1', 'cleanup 1', 'start 2']);
  });

  it('(U2b) the cleanup verdict is in the log line', async () => {
    const lines: string[] = [];
    await startWithRetry(
      (a) => (a.n === 1 ? Promise.reject(new Error(HOST_PORT)) : Promise.resolve('ok')),
      {
        attempts: 2,
        timeoutMs: 1,
        log: (l) => lines.push(l),
        cleanup: () => Promise.resolve('removed'),
      },
    );
    expect(lines[0]).toContain('leftover container: removed');
  });

  it.each([
    ['socket unreachable', new Error('connect ENOENT /var/run/docker.sock')],
    ['image pull failure', new Error('(HTTP code 404) no such container - No such image')],
    ['unhealthy', new Error('Health check failed: unhealthy')],
    ['a non-Error value', 'boom'],
  ])(
    '(U3) %s on attempt 1 is not retried: one call, no cleanup, no log, the same object rethrown',
    async (_name, failure) => {
      const lines: string[] = [];
      let starts = 0;
      let cleanups = 0;
      const caught: unknown = await startWithRetry(
        () => {
          starts++;
          // Deliberate: one case is a non-Error rejection reason, which a real start function can also produce.
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          return Promise.reject(failure);
        },
        {
          attempts: 3,
          timeoutMs: 30_000,
          log: (l) => lines.push(l),
          cleanup: () => {
            cleanups++;
            return Promise.resolve('none');
          },
        },
      ).catch((e: unknown) => e);
      expect(caught).toBe(failure);
      expect(starts).toBe(1);
      expect(cleanups).toBe(0);
      expect(lines).toEqual([]);
    },
  );

  it('(U4) every attempt fails: 3 starts, 3 cleanups, an AggregateError holding every error in order', async () => {
    const e1 = new Error(HOST_PORT);
    const e2 = new Error(INTERNAL_PORT);
    const e3 = new Error(HEALTH);
    const errors = [e1, e2, e3];
    const clock = fakeClock();
    const lines: string[] = [];
    const events: string[] = [];
    const caught: unknown = await startWithRetry(
      (a) => {
        events.push(`start ${String(a.n)}`);
        clock.advance(10_000);
        return Promise.reject(errors[a.n - 1] ?? new Error('test bug: no error for this attempt'));
      },
      {
        attempts: 3,
        timeoutMs: 30_000,
        log: (l) => lines.push(l),
        cleanup: (a) => {
          events.push(`cleanup ${String(a.n)}`);
          return Promise.resolve('none');
        },
        now: clock.now,
      },
    ).catch((e: unknown) => e);

    expect(events).toEqual([
      'start 1',
      'cleanup 1',
      'start 2',
      'cleanup 2',
      'start 3',
      'cleanup 3',
    ]);
    expect(caught).toBeInstanceOf(AggregateError);
    const aggregate = caught as AggregateError;
    expect(aggregate.errors).toEqual([e1, e2, e3]);
    expect(aggregate.errors[0]).toBe(e1);
    expect(aggregate.errors[1]).toBe(e2);
    expect(aggregate.errors[2]).toBe(e3);
    expect(aggregate.cause).toBe(e3);
    expect(aggregate.message).toContain(`#1 [host-port] ${HOST_PORT}`);
    expect(aggregate.message).toContain(`#2 [internal-port] ${INTERNAL_PORT}`);
    expect(aggregate.message).toContain(`#3 [health-check] ${HEALTH}`);
    expect(aggregate.message).toContain('3 attempt(s)');

    // Each attempt's line names its own kind; the last says there is nothing left; then one give-up line.
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain('attempt 1/3 failed after 10000 ms [host-port timeout]');
    expect(lines[0]).toMatch(/retrying$/);
    expect(lines[1]).toContain('attempt 2/3 failed after 10000 ms [internal-port timeout]');
    expect(lines[2]).toContain('attempt 3/3 failed after 10000 ms [health-check timeout]');
    expect(lines[2]).toMatch(/no attempts left$/);
    expect(lines[3]).toBe('[global-setup] container start gave up after 3/3 attempts in 30000 ms');
  });

  it('(U5) a failing cleanup stops the retries and is part of the aggregate', async () => {
    const e1 = new Error(HOST_PORT);
    const cleanupError = new Error('docker: removal of container is already in progress');
    const lines: string[] = [];
    let starts = 0;
    const caught: unknown = await startWithRetry(
      () => {
        starts++;
        return Promise.reject(e1);
      },
      {
        attempts: 3,
        timeoutMs: 30_000,
        log: (l) => lines.push(l),
        cleanup: () => Promise.reject(cleanupError),
      },
    ).catch((e: unknown) => e);
    expect(starts).toBe(1);
    expect(caught).toBeInstanceOf(AggregateError);
    const aggregate = caught as AggregateError;
    expect(aggregate.errors).toEqual([e1, cleanupError]);
    expect(aggregate.errors[0]).toBe(e1);
    expect(aggregate.errors[1]).toBe(cleanupError);
    expect(aggregate.message).toContain(HOST_PORT);
    expect(aggregate.message).toContain('cleanup after attempt 1 failed');
    expect(aggregate.message).toContain(cleanupError.message);
    expect(lines.some((l) => l.includes('cleanup after attempt 1 failed'))).toBe(true);
  });

  it('(U6) every attempt gets the configured timeout and the attempt count', async () => {
    const seen: StartAttempt[] = [];
    await startWithRetry(
      (a) => {
        seen.push(a);
        return a.n < 3 ? Promise.reject(new Error(HOST_PORT)) : Promise.resolve('ok');
      },
      {
        attempts: 3,
        timeoutMs: 12_345,
        log: () => undefined,
        cleanup: () => Promise.resolve('none'),
      },
    );
    expect(seen).toEqual([
      { n: 1, attempts: 3, timeoutMs: 12_345 },
      { n: 2, attempts: 3, timeoutMs: 12_345 },
      { n: 3, attempts: 3, timeoutMs: 12_345 },
    ]);
  });

  it.each([
    [0, 30_000],
    [-1, 30_000],
    [1.5, 30_000],
    [Number.NaN, 30_000],
    [3, 0],
    [3, -5],
    [3, Number.NaN],
    [3, Number.POSITIVE_INFINITY],
  ])(
    '(U6b) invalid options attempts=%s timeoutMs=%s throw RangeError and start nothing',
    async (attempts, timeoutMs) => {
      let starts = 0;
      const caught: unknown = await startWithRetry(
        () => {
          starts++;
          return Promise.resolve('x');
        },
        { attempts, timeoutMs, log: () => undefined },
      ).catch((e: unknown) => e);
      expect(caught).toBeInstanceOf(RangeError);
      expect(starts).toBe(0);
    },
  );

  it('(U8) a retryable failure followed by a non-retryable one stops at attempt 2 with both errors', async () => {
    const e1 = new Error(HOST_PORT);
    const e2 = new Error('Health check failed: unhealthy');
    let starts = 0;
    const events: string[] = [];
    const caught: unknown = await startWithRetry(
      (a) => {
        starts++;
        return Promise.reject(a.n === 1 ? e1 : e2);
      },
      {
        attempts: 3,
        timeoutMs: 30_000,
        log: () => undefined,
        cleanup: (a) => {
          events.push(`cleanup ${String(a.n)}`);
          return Promise.resolve('none');
        },
      },
    ).catch((e: unknown) => e);
    expect(starts).toBe(2);
    // Only the retryable attempt is cleaned up by this layer; the non-retryable error is surfaced as is.
    expect(events).toEqual(['cleanup 1']);
    expect(caught).toBeInstanceOf(AggregateError);
    const aggregate = caught as AggregateError;
    expect(aggregate.errors).toEqual([e1, e2]);
    expect(aggregate.errors[1]).toBe(e2);
    expect(aggregate.cause).toBe(e2);
    expect(aggregate.message).toContain(`#1 [host-port] ${HOST_PORT}`);
    expect(aggregate.message).toContain('#2 [not retryable] Health check failed: unhealthy');
  });
});
