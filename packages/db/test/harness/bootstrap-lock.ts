import pg from 'pg';

import { BOOTSTRAP_LOCK_KEY } from '../../src/bootstrap/bootstrap.js';
import { urlFor } from './test-db.js';
import type { PgHarness } from './types.js';

/** Upper bound on waiting for the cluster-wide bootstrap lock: a wedged holder becomes an error, not a hang. */
const CLUSTER_LOCK_TIMEOUT = '30s';

/** Adds application_name to a connection URL (the harness URLs carry no query string). */
export function withApplicationName(url: string, applicationName: string | undefined): string {
  return applicationName === undefined
    ? url
    : `${url}?application_name=${encodeURIComponent(applicationName)}`;
}

/**
 * Roles are cluster-wide but a pg_advisory lock is scoped to one database, so `bootstrap()`'s own lock cannot
 * serialise bootstraps of DIFFERENT databases of the one test container. The harness is the only place that
 * creates many DriftGuard databases on one cluster, so it serialises them here: a session advisory lock on the
 * same key, taken in the `postgres` maintenance database (a lock space no DriftGuard database shares).
 * lock_timeout bounds the wait. The session ends in `finally`, which releases the lock even if the unlock fails.
 */
export async function withClusterBootstrapLock<T>(
  h: PgHarness,
  fn: () => Promise<T>,
  applicationName?: string,
): Promise<T> {
  const client = new pg.Client({
    connectionString: withApplicationName(urlFor(h, 'postgres', 'postgres'), applicationName),
  });
  // A teardown that terminates this session by application_name must not become an unhandled 'error' event.
  client.on('error', () => undefined);
  await client.connect();
  try {
    await client.query(`SET lock_timeout = '${CLUSTER_LOCK_TIMEOUT}'`);
    await client.query('SELECT pg_advisory_lock($1::bigint)', [String(BOOTSTRAP_LOCK_KEY)]);
    return await fn();
  } finally {
    await client
      .query('SELECT pg_advisory_unlock($1::bigint)', [String(BOOTSTRAP_LOCK_KEY)])
      .catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

async function observer<T>(h: PgHarness, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  // Superuser: a role outside pg_read_all_stats sees null wait events for other roles' sessions.
  const client = new pg.Client({
    connectionString: withApplicationName(urlFor(h, 'postgres', 'postgres'), 'dgtest-observer'),
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/**
 * Waits until at least `expected` sessions whose application_name starts with `appPrefix` are blocked on a
 * lock, in ANY database of the cluster. BOUNDED: throws after `timeoutMs`, naming what was awaited and the
 * sessions seen. The application_name keeps other test files' sessions out of the count.
 */
export async function waitForBlockedSessions(
  h: PgHarness,
  appPrefix: string,
  expected: number,
  what: string,
  timeoutMs = 10_000,
): Promise<void> {
  await observer(h, async (c) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const { rows } = await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE starts_with(application_name, $1) AND wait_event_type = 'Lock'`,
        [appPrefix],
      );
      if ((rows[0]?.n ?? 0) >= expected) return;
      if (Date.now() > deadline) {
        const seen = await c.query(
          `SELECT application_name, datname, state, wait_event_type, wait_event, left(query, 70) AS query
           FROM pg_stat_activity WHERE starts_with(application_name, $1)`,
          [appPrefix],
        );
        throw new Error(
          `timed out after ${String(timeoutMs)} ms waiting for ${String(expected)} session(s) named ${appPrefix}* to block on a lock: ${what}. ` +
            `Sessions seen: ${JSON.stringify(seen.rows)}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  });
}

/**
 * Cancels the running query of every session whose application_name starts with `appPrefix` (teardown, step 1).
 * A cancelled bootstrap rolls back and closes its own client cleanly; terminating its connection instead makes
 * node-postgres emit an 'error' event on a client the harness cannot reach, which vitest reports as unhandled.
 */
export async function cancelSessions(h: PgHarness, appPrefix: string): Promise<number> {
  return observer(h, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM (
         SELECT pg_cancel_backend(pid) FROM pg_stat_activity
         WHERE starts_with(application_name, $1) AND pid <> pg_backend_pid()
       ) AS t`,
      [appPrefix],
    );
    return rows[0]?.n ?? 0;
  });
}

/** Terminates every session whose application_name starts with `appPrefix` (teardown, last resort). */
export async function terminateSessions(h: PgHarness, appPrefix: string): Promise<number> {
  return observer(h, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM (
         SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE starts_with(application_name, $1) AND pid <> pg_backend_pid()
       ) AS t`,
      [appPrefix],
    );
    return rows[0]?.n ?? 0;
  });
}
