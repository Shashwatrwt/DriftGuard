import { randomBytes } from 'node:crypto';

import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { describe, expect, it } from 'vitest';

import { postgresStarter, startContainerExists } from '../harness/postgres-container.js';
import { classifyStartError, startWithRetry } from '../harness/start-retry.js';

/**
 * The retry against a real Docker daemon. It starts its OWN container (a fresh password, its own label); it never
 * touches the shared cluster that global setup prepared. Attempt 1 is given a 1 ms startup timeout, which no
 * Postgres can meet, so it must fail with one of the three startup-timeout messages. This also notices a
 * Testcontainers upgrade that rewords those messages: the classifier would stop matching and the retry would
 * silently become a no-op.
 */
describe('container start retry (real Docker)', () => {
  it('(C1) a start that times out is retried on a fresh container and the failed one is gone', async () => {
    const starter = postgresStarter(randomBytes(18).toString('hex'));
    const attemptErrors: unknown[] = [];
    const lines: string[] = [];
    let started: StartedPostgreSqlContainer | undefined;
    try {
      const result = await startWithRetry(
        (a) =>
          starter.start(a.n === 1 ? { ...a, timeoutMs: 1 } : a).catch((error: unknown) => {
            attemptErrors.push(error);
            throw error;
          }),
        {
          attempts: 3,
          timeoutMs: 30_000,
          cleanup: starter.cleanup,
          log: (line) => lines.push(line),
        },
      );
      started = result.value;

      // Retried at least once (>= 2, not == 2: a slow host may need another try, and that is fine).
      expect(result.attempts).toBeGreaterThanOrEqual(2);

      // Attempt 1 failed with one of the three timeout kinds, after the 1 ms it was given.
      const first = attemptErrors[0];
      expect(classifyStartError(first)).toBeDefined();
      expect((first as Error).message).toMatch(/ after 1ms$/);
      expect(lines[0]).toMatch(
        /^\[global-setup\] container start attempt 1\/3 failed after \d+ ms \[(?:host-port|internal-port|health-check) timeout\]: .+ after 1ms; leftover container: (?:none|removed); retrying$/,
      );

      // POSITIVE CONTROL: the lookup used below does find a container that exists. Without this, "nothing found"
      // could just mean the lookup is broken (wrong label, wrong status filter).
      expect(await startContainerExists(starter.labelOf(result.attempts))).toBe(true);

      // No container from any failed attempt remains, in any state.
      for (let n = 1; n < result.attempts; n++) {
        expect(await startContainerExists(starter.labelOf(n))).toBe(false);
      }

      // The final server is the one we asked for: it answers.
      const client = new pg.Client({ connectionString: started.getConnectionUri() });
      await client.connect();
      try {
        const res = await client.query<{ one: number }>('SELECT 1 AS one');
        expect(res.rows[0]?.one).toBe(1);
      } finally {
        await client.end();
      }
    } finally {
      await started?.stop({ remove: true, removeVolumes: true });
    }
    // Removed in finally above; nothing of this test's may outlive it.
    for (let n = 1; n <= 3; n++) {
      expect(await startContainerExists(starter.labelOf(n))).toBe(false);
    }
  }, 120_000);

  it('(C2) cleanup() itself stops and removes a running container labelled for the attempt', async () => {
    // C1 cannot cover this: Testcontainers removes a container whose wait failed before our cleanup looks, so
    // there the cleanup reports "none". Here a healthy container stands in for a leftover one.
    const starter = postgresStarter(randomBytes(18).toString('hex'));
    const attempt = { n: 1, attempts: 3, timeoutMs: 30_000 };
    try {
      await starter.start(attempt);
      expect(await startContainerExists(starter.labelOf(1))).toBe(true); // positive control
      expect(await starter.cleanup(attempt)).toBe('removed');
      expect(await startContainerExists(starter.labelOf(1))).toBe(false);
      // Nothing left to clean: the second call says so and does not throw.
      expect(await starter.cleanup(attempt)).toBe('none');
    } finally {
      // Already removed above; this only matters if an assertion failed before the cleanup ran.
      await starter.cleanup(attempt).catch(() => undefined);
    }
  }, 120_000);
});
