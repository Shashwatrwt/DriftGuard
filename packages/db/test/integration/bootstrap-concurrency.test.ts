import { randomBytes } from 'node:crypto';

import pg from 'pg';
import { describe, expect, inject, it } from 'vitest';

import { bootstrap } from '../../src/bootstrap/bootstrap.js';
import {
  cancelSessions,
  createTestDatabase,
  OWNER_ROLE,
  terminateSessions,
  urlFor,
  waitForBlockedSessions,
  withApplicationName,
  withClusterBootstrapLock,
} from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * Two concurrent bootstraps both rewrite the cluster-wide rows of driftguard_app and driftguard_auth. ALTER ROLE
 * takes no lock on the role: it updates the pg_authid tuple, waits for any other transaction that already
 * updated it, and then fails with XX000 "tuple concurrently updated" (heap_update returns TM_Updated).
 *
 * The overlap is made deterministic, with no sleeps:
 *   1. a holder transaction updates the pg_database row of database A (an uncommitted GRANT CONNECT);
 *   2. bootstrap A runs ALTER ROLE (pg_authid updated, uncommitted) and then blocks on its own GRANT CONNECT,
 *      which needs that same pg_database row. It is now provably in the middle of its transaction;
 *   3. bootstrap B starts and blocks (in ALTER ROLE, or on a lock that serialises it);
 *   4. the holder ROLLS BACK (a COMMIT would make A fail the same way), A finishes, B gets its turn.
 * Every session carries a per-scenario application_name, so a failed assertion cannot leave a session behind
 * (the finally block terminates them by name) and other files' sessions never count towards a wait.
 */
const h = inject('pgHarness');

type Outcome = 'resolved' | `rejected: ${string}`;

interface Run {
  a: Outcome;
  b: Outcome;
  /** Order in which the two bootstraps settled. */
  order: string[];
}

const rawBootstrap =
  (name: string) =>
  async (db: TestDb): Promise<void> => {
    await bootstrap({
      adminUrl: withApplicationName(urlFor(h, 'postgres', db.name), name),
      appPassword: h.appPassword,
      authPassword: h.authPassword,
      migratingRole: OWNER_ROLE,
    });
  };

async function scenario(options: {
  sameDatabase: boolean;
  /** Starts one bootstrap of `db`; every connection it opens must carry `appName`. */
  start: (db: TestDb, appName: string) => Promise<void>;
  /** Raw bootstrap() calls do not take the harness lock, so the scenario holds it itself. */
  holdClusterLock: boolean;
}): Promise<Run> {
  const app = `dgtest-bsc-${randomBytes(4).toString('hex')}`;
  const dbA = await createTestDatabase({ template: false });
  const dbB = options.sameDatabase ? dbA : await createTestDatabase({ template: false });
  const holder = new pg.Client({
    connectionString: withApplicationName(dbA.ownerUrl, `${app}-holder`),
  });
  holder.on('error', () => undefined); // a teardown termination must not become an unhandled error
  const order: string[] = [];
  const settle = async (label: string, p: Promise<void>): Promise<Outcome> => {
    try {
      await p;
      return 'resolved';
    } catch (error) {
      return `rejected: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      order.push(label);
    }
  };

  const body = async (): Promise<Run> => {
    let held = false;
    let a: Promise<Outcome> | undefined;
    let b: Promise<Outcome> | undefined;
    try {
      await holder.connect();
      await holder.query('BEGIN');
      await holder.query(`GRANT CONNECT ON DATABASE ${dbA.name} TO driftguard_app`);
      held = true;

      a = settle('A', options.start(dbA, `${app}-a`));
      await waitForBlockedSessions(h, `${app}-a`, 1, 'bootstrap A, blocked inside its transaction');
      b = settle('B', options.start(dbB, `${app}-b`));
      await waitForBlockedSessions(h, `${app}-b`, 1, 'bootstrap B, waiting for A');

      await holder.query('ROLLBACK');
      held = false;
      const [outA, outB] = await Promise.all([a, b]);
      return { a: outA, b: outB, order };
    } finally {
      // Graceful first: release the holder so both bootstraps can finish and close their own clients.
      if (held) await holder.query('ROLLBACK').catch(() => undefined);
      const settled = Promise.allSettled([a, b]);
      const within = (ms: number): Promise<boolean> =>
        Promise.race([
          settled.then(() => true),
          new Promise<boolean>((resolve) => {
            setTimeout(() => {
              resolve(false);
            }, ms);
          }),
        ]);
      // Backstop for a failed assertion or a wedge, by application_name: cancel first (a cancelled bootstrap
      // rolls back and closes its own client), terminate only what is still alive.
      if (!(await within(5000))) {
        await cancelSessions(h, app);
        if (!(await within(3000))) {
          await terminateSessions(h, app);
          await settled;
        }
      }
      await holder.end().catch(() => undefined);
    }
  };

  try {
    return options.holdClusterLock ? await withClusterBootstrapLock(h, body, app) : await body();
  } finally {
    await terminateSessions(h, app);
    await dbA.drop();
    if (dbB !== dbA) await dbB.drop();
  }
}

describe('bootstrap under concurrency', () => {
  it('(i) two bootstraps of the SAME database: the second waits for the first and succeeds, in order', async () => {
    const run = await scenario({
      sameDatabase: true,
      holdClusterLock: true,
      start: (db, name) => rawBootstrap(name)(db),
    });
    expect(run).toEqual({ a: 'resolved', b: 'resolved', order: ['A', 'B'] });
  });

  it('(ii) characterisation: two RAW bootstraps of DIFFERENT databases still collide (the lock is per database)', async () => {
    const run = await scenario({
      sameDatabase: false,
      holdClusterLock: true,
      start: (db, name) => rawBootstrap(name)(db),
    });
    expect(run.a).toBe('resolved');
    expect(run.b).toMatch(/^rejected: .*tuple concurrently updated/);
  });

  it('(iii) two bootstraps of DIFFERENT databases through the harness: serialised, both succeed, in order', async () => {
    const run = await scenario({
      sameDatabase: false,
      holdClusterLock: false,
      start: (db, name) => db.bootstrap({ serialise: true, applicationName: name }),
    });
    expect(run).toEqual({ a: 'resolved', b: 'resolved', order: ['A', 'B'] });
  });
});
