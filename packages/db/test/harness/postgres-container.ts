import { randomBytes } from 'node:crypto';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { getContainerRuntimeClient } from 'testcontainers';

import { startWithRetry } from './start-retry.js';
import type { StartAttempt } from './start-retry.js';

/**
 * The Docker side of the container-start retry (the mechanism itself is start-retry.ts).
 *
 * START_TIMEOUT_MS is derived, not guessed: 2 x the slowest successful start seen in docs/results, rounded up to
 * the next 5 s. START_ATTEMPTS is the largest k with k x START_TIMEOUT_MS < 120 s, the single wait a stuck start
 * costs today, so a start that fails every time is not slower than before.
 * Current values: the worst start seen is 18 250 ms (container-start-full-runs.txt, run 2, api, a full parallel
 * `pnpm test`): 2 x 18.25 = 36.5 s -> 40 s; k = 2, because 3 x 40 s = 120 s is not below 120 s.
 * The first derivation (worst 12 745 ms -> 30 s x 3) is kept in docs/results/container-start-measure.txt.
 * Trade-off: a start that really needs 40 to 120 s used to pass and now fails.
 */
export const START_ATTEMPTS = 2;
export const START_TIMEOUT_MS = 40_000;

/** Label carried by every container this module starts; its value is unique per attempt. */
export const START_LABEL = 'driftguard.test.start-attempt';

const ALL_STATUSES: (
  'created' | 'restarting' | 'running' | 'removing' | 'paused' | 'exited' | 'dead'
)[] = ['created', 'restarting', 'running', 'removing', 'paused', 'exited', 'dead'];

/** The one lookup cleanup and the tests share: a container carrying START_LABEL=`labelValue`, in ANY state. */
async function lookup(labelValue: string) {
  const client = await getContainerRuntimeClient();
  const found = await client.container.fetchByLabel(START_LABEL, labelValue, {
    status: ALL_STATUSES,
  });
  return { client, found };
}

/** True if a container (running or not) is labelled for `labelValue`. */
export async function startContainerExists(labelValue: string): Promise<boolean> {
  return (await lookup(labelValue)).found !== undefined;
}

export interface PostgresStarter {
  /** One start attempt: a FRESH builder each time, so no timeout or health-check state is reused. */
  start: (attempt: StartAttempt) => Promise<StartedPostgreSqlContainer>;
  /**
   * Stops and removes any container labelled for `attempt`, in any state. Testcontainers already does this when
   * its wait fails, but swallows a failure of its own cleanup; this is the check that nothing was left behind.
   */
  cleanup: (attempt: StartAttempt) => Promise<'none' | 'removed'>;
  /** The label value of attempt `n` (for tests that look the container up). */
  labelOf: (n: number) => string;
}

export function postgresStarter(password: string): PostgresStarter {
  const run = randomBytes(8).toString('hex');
  const labelOf = (n: number): string => `${run}-${String(n)}`;
  return {
    labelOf,
    start: (attempt) =>
      new PostgreSqlContainer('postgres:17-alpine')
        .withUsername('postgres')
        .withPassword(password)
        .withStartupTimeout(attempt.timeoutMs)
        .withLabels({ [START_LABEL]: labelOf(attempt.n) })
        .start(),
    cleanup: async (attempt) => {
      const { client, found: left } = await lookup(labelOf(attempt.n));
      if (left === undefined) return 'none';
      try {
        await client.container.stop(left, { timeout: 0 });
        await client.container.remove(left, { removeVolumes: true });
      } catch (error) {
        // Gone between the lookup and here: nothing is left, which is the goal.
        if ((error as { statusCode?: unknown }).statusCode === 404) return 'none';
        throw error;
      }
      return 'removed';
    },
  };
}

/** Starts the suite's Postgres 17, retrying only startup timeouts (see start-retry.ts). */
export function startPostgres(
  password: string,
  log?: (line: string) => void,
): Promise<{ value: StartedPostgreSqlContainer; attempts: number }> {
  const starter = postgresStarter(password);
  return startWithRetry(starter.start, {
    attempts: START_ATTEMPTS,
    timeoutMs: START_TIMEOUT_MS,
    cleanup: starter.cleanup,
    ...(log === undefined ? {} : { log }),
  });
}
