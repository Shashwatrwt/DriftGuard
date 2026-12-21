import pg from 'pg';

import { StepError } from '../../src/pg-steps.js';

const noop = (): void => undefined;
const BACKOFF_CAP_MS = 1000;

export interface ReadinessOptions {
  /** Hard deadline for the whole wait, in ms. Default 15 000. */
  deadlineMs?: number;
  /** First pause between attempts, in ms; doubles up to 1 s. Default 50. */
  backoffMs?: number;
  /** One line per retry. Defaults to stderr. */
  log?: (line: string) => void;
}

export interface ReadinessResult {
  attempts: number;
  retries: number;
  elapsedMs: number;
}

/**
 * The only connect-time failures worth retrying: a reset or early close of the TCP connection, and a server that
 * says it is still starting (57P03). Everything else (bad password, too many clients, a refused port, a timeout)
 * is a real answer and fails at once. MITIGATION: this retries a symptom whose cause is not established.
 */
export function isTransientConnectError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code } = error as { code?: unknown };
  if (code === 'ECONNRESET' || code === '57P03') return true;
  return error instanceof Error && error.message === 'Connection terminated unexpectedly';
}

export function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && !message.includes(code) ? `${message} [${code}]` : message;
}

/** One attempt: connect and SELECT 1 on a fresh client, bounded by `timeoutMs`. Writes nothing. */
async function probeOnce(url: string, timeoutMs: number): Promise<void> {
  const client = new pg.Client({
    connectionString: url,
    connectionTimeoutMillis: timeoutMs,
    query_timeout: timeoutMs,
  });
  // A drop after connect is also delivered as 'error' on the client; without a listener it would be unhandled.
  // The same failure rejects connect() or query() below, so nothing is lost by ignoring the event here.
  client.on('error', noop);
  try {
    await client.connect();
    await client.query('SELECT 1');
  } finally {
    await client.end().catch(noop);
  }
}

/**
 * Waits until the server accepts a connection and answers `SELECT 1`, retrying ONLY transient connect failures
 * (see isTransientConnectError) until `deadlineMs`, then throws the last error as a StepError naming "readiness".
 * Every retry is logged with its attempt number and elapsed time. It never retries anything but this probe: the
 * steps after it (CREATE ROLE...) are not idempotent.
 */
export async function waitForPostgres(
  url: string,
  options: ReadinessOptions = {},
): Promise<ReadinessResult> {
  const deadlineMs = options.deadlineMs ?? 15_000;
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  let backoff = options.backoffMs ?? 50;
  const started = Date.now();

  for (let attempt = 1; ; attempt++) {
    try {
      await probeOnce(url, Math.max(deadlineMs - (Date.now() - started), 1));
      return { attempts: attempt, retries: attempt - 1, elapsedMs: Date.now() - started };
    } catch (error) {
      const elapsed = Date.now() - started;
      if (!isTransientConnectError(error)) throw new StepError('global-setup', 'readiness', error);
      if (elapsed + backoff >= deadlineMs) {
        throw new StepError(
          'global-setup',
          'readiness',
          new Error(
            `gave up after ${String(attempt)} attempt(s) in ${String(elapsed)} ms: ${describeError(error)}`,
            { cause: error },
          ),
        );
      }
      log(
        `[global-setup] step "readiness" attempt ${String(attempt)} failed after ${String(elapsed)} ms: ${describeError(error)}; retrying in ${String(backoff)} ms`,
      );
      await new Promise((resolve) => setTimeout(resolve, backoff));
      backoff = Math.min(backoff * 2, BACKOFF_CAP_MS);
    }
  }
}
