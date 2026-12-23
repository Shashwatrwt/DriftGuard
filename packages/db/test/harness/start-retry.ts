/**
 * Retry of a container start, as a mechanism with no Docker in it (the Docker adapter is postgres-container.ts).
 *
 * MITIGATION, not a fix: Testcontainers' wait for the published port sometimes times out on this machine
 * ("Port N not bound after 120000ms") and a fresh container then starts fine. The cause is not known. This
 * retries ONLY the three startup-timeout messages below, so that an unreachable daemon, a failed image pull or an
 * unhealthy server still fail at once, exactly as before.
 */

export interface StartAttempt {
  /** 1-based attempt number. */
  n: number;
  attempts: number;
  /** Startup timeout the attempt must use, in ms. */
  timeoutMs: number;
}

export type StartTimeoutKind = 'host-port' | 'internal-port' | 'health-check';

export interface StartRetryOptions {
  /** Total tries including the first; an integer >= 1. */
  attempts: number;
  /** Per-attempt startup timeout handed to `startFn`, in ms; finite and > 0. */
  timeoutMs: number;
  /** One line per failed attempt plus one give-up line. Defaults to stderr. */
  log?: (line: string) => void;
  /**
   * Called after every attempt that failed with a startup timeout, before the next start. Must stop and remove
   * whatever that attempt left behind and report whether it had to remove something. A throw here ends the
   * retrying: a leak cannot be ruled out, so no further container is started.
   */
  cleanup?: (attempt: StartAttempt) => Promise<'none' | 'removed'>;
  /** Clock in ms; injected by unit tests. Defaults to Date.now. */
  now?: () => number;
}

/**
 * The messages Testcontainers 12.2.2 throws when a startup wait runs out (host-port-wait-strategy.js,
 * health-check-wait-strategy.js). Anchored on purpose: "Health check failed: unhealthy" is a real answer from
 * the server and must not match. A Testcontainers upgrade that rewords these turns the retry into a no-op;
 * test/integration/container-start.test.ts exists to notice that.
 */
const PATTERNS: readonly (readonly [StartTimeoutKind, RegExp])[] = [
  ['host-port', /^Port \d+ not bound after \d+ms$/],
  ['internal-port', /^Port \d+\/(?:tcp|udp|sctp) not bound after \d+ms$/],
  ['health-check', /^Health check not healthy after \d+ms$/],
];

/** Which startup timeout `error` is, or undefined if it is anything else (including a non-Error value). */
export function classifyStartError(error: unknown): StartTimeoutKind | undefined {
  if (!(error instanceof Error)) return undefined;
  for (const [kind, pattern] of PATTERNS) {
    if (pattern.test(error.message)) return kind;
  }
  return undefined;
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Runs `startFn` up to `attempts` times, with no sleep between tries (a start that timed out already waited).
 *
 * - First try succeeds: the value comes back, nothing is logged.
 * - A non-retryable error on the FIRST try is rethrown as the same object: behaviour is unchanged from a plain start.
 * - A startup timeout is cleaned up (see `cleanup`), logged with its matched kind, and retried.
 * - Any other stop (every attempt failed, a non-retryable error after a retry, a failing cleanup) throws an
 *   AggregateError whose `.errors` are every attempt's error by identity, in order (plus the cleanup error), whose
 *   message lists them all, and whose `cause` is the last attempt's error.
 */
export async function startWithRetry<T>(
  startFn: (attempt: StartAttempt) => Promise<T>,
  options: StartRetryOptions,
): Promise<{ value: T; attempts: number }> {
  const { attempts, timeoutMs } = options;
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new RangeError(`attempts must be an integer >= 1, got ${String(attempts)}`);
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(`timeoutMs must be a finite number > 0, got ${String(timeoutMs)}`);
  }
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const now = options.now ?? Date.now;
  const begun = now();

  const errors: unknown[] = [];
  const notes: string[] = [];
  const aggregate = (summary: string): AggregateError =>
    new AggregateError(errors, `container start ${summary}: ${notes.join('; ')}`, {
      cause: errors[errors.length - 1],
    });

  for (let n = 1; n <= attempts; n++) {
    const attempt: StartAttempt = { n, attempts, timeoutMs };
    const attemptBegun = now();
    try {
      return { value: await startFn(attempt), attempts: n };
    } catch (error) {
      const kind = classifyStartError(error);
      if (kind === undefined) {
        if (errors.length === 0) throw error;
        errors.push(error);
        notes.push(`#${String(n)} [not retryable] ${describe(error)}`);
        log(
          `[global-setup] container start attempt ${String(n)}/${String(attempts)} failed with a non-retryable error after ${String(now() - attemptBegun)} ms; not retrying`,
        );
        throw aggregate(`stopped at attempt ${String(n)}/${String(attempts)}`);
      }
      errors.push(error);
      notes.push(`#${String(n)} [${kind}] ${describe(error)}`);
      const failedAfter = now() - attemptBegun;

      let leftover: 'none' | 'removed' = 'none';
      if (options.cleanup !== undefined) {
        try {
          leftover = await options.cleanup(attempt);
        } catch (cleanupError) {
          errors.push(cleanupError);
          notes.push(`cleanup after attempt ${String(n)} failed: ${describe(cleanupError)}`);
          log(
            `[global-setup] container start attempt ${String(n)}/${String(attempts)} failed [${kind} timeout] and cleanup after attempt ${String(n)} failed: ${describe(cleanupError)}; not retrying`,
          );
          throw aggregate(`stopped at attempt ${String(n)}/${String(attempts)}`);
        }
      }
      log(
        `[global-setup] container start attempt ${String(n)}/${String(attempts)} failed after ${String(failedAfter)} ms [${kind} timeout]: ${describe(error)}; leftover container: ${leftover}; ${n < attempts ? 'retrying' : 'no attempts left'}`,
      );
    }
  }

  log(
    `[global-setup] container start gave up after ${String(attempts)}/${String(attempts)} attempts in ${String(now() - begun)} ms`,
  );
  throw aggregate(`failed after ${String(attempts)} attempt(s) in ${String(now() - begun)} ms`);
}
