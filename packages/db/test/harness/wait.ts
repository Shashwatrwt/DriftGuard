import type pg from 'pg';

/**
 * Waits until at least `expected` sessions of this database are blocked on a lock (pg_stat_activity
 * wait_event_type = 'Lock'). Used by the concurrency tests to make an overlap deterministic: a transaction
 * holds a row lock, the racing calls are started, and the holder is released only once they are all blocked.
 *
 * BOUNDED: gives up after `timeoutMs` (default 5 s) and throws an Error that names what was awaited and lists
 * the sessions it could see, so a hang can never become a silent test-suite timeout.
 *
 * Poll through a pool of the SAME ROLE as the blocked sessions (the app role): a role that is not a member of
 * pg_read_all_stats sees null wait events for other roles' sessions, so an owner-role poll would wait forever.
 * Each `pool.query` is its own transaction, so it reads a fresh pg_stat_activity snapshot (a snapshot is cached
 * for the duration of a transaction, which is why a poll loop INSIDE one transaction never sees a change).
 */
export async function waitForLockWaiters(
  pool: pg.Pool,
  expected: number,
  what: string,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if ((rows[0]?.n ?? 0) >= expected) return;
    if (Date.now() > deadline) {
      const seen = await pool.query(
        `SELECT state, wait_event_type, wait_event, left(query, 70) AS query FROM pg_stat_activity
         WHERE datname = current_database() AND pid <> pg_backend_pid()`,
      );
      throw new Error(
        `timed out after ${String(timeoutMs)} ms waiting for ${String(expected)} session(s) to block on a lock: ${what}. ` +
          `Sessions seen: ${JSON.stringify(seen.rows)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
