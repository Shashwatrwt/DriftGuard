import pg from 'pg';

import { bootstrap } from '../../src/bootstrap/bootstrap.js';
import { runMigrations } from '../../src/migrate/migrate.js';
import { createStepGuard, StepError } from '../../src/pg-steps.js';
import { waitForPostgres } from './readiness.js';
import { OWNER_ROLE, TEMPLATE_DB, urlFor } from './test-db.js';
import type { PgHarness } from './types.js';

export interface PrepareOptions {
  /** Hard deadline of the readiness wait, in ms (default 15 000). */
  readinessDeadlineMs?: number;
  /** First backoff between readiness attempts, in ms (doubles up to 1 s; default 50). */
  backoffMs?: number;
  /** Receives one line per event (retries, the run summary). Defaults to stderr. */
  log?: (line: string) => void;
  /** Time origin (Date.now()) for the step timestamps in the summary line; defaults to the call time. */
  originMs?: number;
  /** How many tries the container start took (1 = no retry). Shown in the summary; "-" when not given. */
  startAttempts?: number;
}

/**
 * Everything global setup does once the container exists: waits for it to answer, creates the NOSUPERUSER
 * BYPASSRLS owner role and the template database, bootstraps roles, and migrates (as the owner) into the template.
 * The container superuser is used here only.
 *
 * Only the readiness probe is retried (MITIGATION, see readiness.ts). Every later step runs once: CREATE ROLE is
 * not idempotent, so a retry after an ambiguous drop could turn a lost reply into a "role already exists" error.
 * A lost connection in any step rejects with that step's name. One summary line (host port, retries, step
 * timestamps, where it failed) is logged per run, on success and on failure; it carries no credentials.
 */
export async function prepareCluster(
  full: PgHarness,
  options: PrepareOptions = {},
): Promise<{ retries: number }> {
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const origin = options.originMs ?? Date.now();
  const marks: string[] = [];
  const mark = (name: string): void => {
    marks.push(`${name}=${String(Date.now() - origin)}`);
  };
  let retries = 0;
  let current = 'readiness';
  let failure: unknown;

  try {
    mark('start');
    // Counted from the log lines so the summary also has the number when readiness gives up and throws.
    await waitForPostgres(urlFor(full, 'postgres', 'postgres'), {
      deadlineMs: options.readinessDeadlineMs ?? 15_000,
      ...(options.backoffMs === undefined ? {} : { backoffMs: options.backoffMs }),
      log: (line) => {
        retries++;
        log(line);
      },
    });
    mark('ready');

    current = 'admin';
    const guard = createStepGuard('global-setup');
    const admin = new pg.Client({ connectionString: urlFor(full, 'postgres', 'postgres') });
    admin.on('error', guard.onError);
    try {
      await guard.step('connect admin', () => admin.connect());
      await guard.step('create owner role', () =>
        admin.query(
          `CREATE ROLE ${OWNER_ROLE} LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${full.ownerPassword}'`,
        ),
      );
      await guard.step('create template database', () =>
        admin.query(`CREATE DATABASE ${TEMPLATE_DB} OWNER ${OWNER_ROLE}`),
      );
    } finally {
      await admin.end().catch(() => undefined);
    }
    mark('roles');

    // No cluster bootstrap lock needed: global setup finishes before any test file starts, so nothing else can be
    // bootstrapping this container yet (test files serialise through TestDb.bootstrap, see bootstrap-lock.ts).
    current = 'bootstrap';
    await bootstrap({
      adminUrl: urlFor(full, 'postgres', TEMPLATE_DB),
      appPassword: full.appPassword,
      authPassword: full.authPassword,
      migratingRole: OWNER_ROLE,
    });
    mark('bootstrap');

    current = 'migrate';
    await runMigrations(urlFor(full, OWNER_ROLE, TEMPLATE_DB));
    mark('migrate');
    return { retries };
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const failedAt =
      failure === undefined
        ? ''
        : `; failed at ${failure instanceof StepError ? failure.step : current}`;
    log(
      `[global-setup] postgres ${full.host}:${String(full.port)} start attempts=${options.startAttempts === undefined ? '-' : String(options.startAttempts)} readiness retries=${String(retries)}; t+ms ${marks.join(' ')}${failedAt}`,
    );
  }
}
