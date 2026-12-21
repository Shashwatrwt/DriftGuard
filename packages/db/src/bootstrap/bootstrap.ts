import pg from 'pg';

import { createStepGuard } from '../pg-steps.js';
import { APP_ROLE, AUTH_ROLE } from '../roles.js';

/**
 * Key of the advisory lock that serialises bootstrap (ASCII "DGBOOT01", a positive int64). Advisory locks are
 * scoped to ONE database (the lock tag carries the database OID), so this serialises bootstraps of the same
 * database. Roles are cluster-wide: serialising bootstraps of different databases on one cluster is the
 * caller's job (docs/adr/0019-bootstrap-serialisation.md).
 */
export const BOOTSTRAP_LOCK_KEY = 0x4447_424f_4f54_3031n;

export interface BootstrapOptions {
  /** Connection with enough rights to create roles (superuser, or CREATEROLE + owner of the database). */
  adminUrl: string;
  /** Password for the app role. Required; never defaulted. */
  appPassword: string;
  /** Password for the identity role driftguard_auth (M2 spec §3.2). Required; never defaulted. */
  authPassword: string;
  /**
   * Role that will run the migrations (creates the tables). Default privileges are per creating role, so
   * they must name it. Defaults to the role of the admin connection (dev: the compose superuser).
   */
  migratingRole?: string;
}

/**
 * Idempotent: creates or re-asserts the two login roles and the app role's default privileges. Run it against
 * the target database before migrations. In real deployments role creation is infrastructure (spec D18).
 *
 * Safe to run concurrently against ONE database: the transaction takes `BOOTSTRAP_LOCK_KEY` first, so two runs
 * take turns. It does not serialise runs against DIFFERENT databases of one cluster (the lock is per database,
 * the roles are not); one DriftGuard database per cluster is the supported shape (ADR 0019).
 *
 * The auth role gets NO default privileges: its grants are explicit in migration 0006, so a table added later
 * is invisible to it until someone grants it on purpose (ADR 0015).
 */
export async function bootstrap(options: BootstrapOptions): Promise<void> {
  if (options.appPassword === '') throw new Error('appPassword must not be empty');
  if (options.authPassword === '') throw new Error('authPassword must not be empty');

  // Every connection-level failure (a drop, a reset, a server shutdown) rejects with the name of the step it
  // interrupted; a statement the server rejected (SQLSTATE class with severity ERROR) is rethrown unchanged.
  const guard = createStepGuard('bootstrap');
  const client = new pg.Client({ connectionString: options.adminUrl });
  // Without this listener a socket that closes under a connected client is an unhandled 'error' event.
  client.on('error', guard.onError);
  let began = false;
  try {
    await guard.step('connect', () => client.connect());
    // READ COMMITTED on purpose: every statement below must see what the bootstrap we waited for has committed.
    // Under a REPEATABLE READ server default the snapshot would be taken at the lock statement, the EXISTS check
    // would miss a role committed meanwhile, and CREATE ROLE would fail with 23505.
    await guard.step('begin', () => client.query('BEGIN ISOLATION LEVEL READ COMMITTED'));
    began = true;
    // First statement, transaction-scoped: released by COMMIT or ROLLBACK, or when the session ends, so there is
    // no unlock path to get wrong. ALTER ROLE takes no lock on the role (two concurrent ones fail with
    // "tuple concurrently updated"); this makes them take turns.
    await guard.step('take bootstrap lock', () =>
      client.query('SELECT pg_advisory_xact_lock($1::bigint)', [String(BOOTSTRAP_LOCK_KEY)]),
    );

    for (const [role, password] of [
      [APP_ROLE, options.appPassword],
      [AUTH_ROLE, options.authPassword],
    ] as const) {
      // format() with %I / %L quotes identifiers and literals server-side: no string splicing in JS.
      const exists = await guard.step(`check role ${role}`, () =>
        client.query<{ exists: boolean }>(
          'SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists',
          [role],
        ),
      );
      const verb = exists.rows[0]?.exists === true ? 'ALTER' : 'CREATE';
      const statements = await guard.step(`render statements for ${role}`, () =>
        client.query<{ stmt: string }>(
          `SELECT stmt FROM unnest(ARRAY[
           format('%s ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L',
                  $1::text, $2::text, $3::text),
           format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), $2::text),
           'REVOKE CREATE ON SCHEMA public FROM PUBLIC',
           format('GRANT USAGE ON SCHEMA public TO %I', $2::text)
         ]) AS stmt`,
          [verb, role, password],
        ),
      );
      for (const { stmt } of statements.rows) {
        await guard.step(`apply statements for ${role}`, () => client.query(stmt));
      }
    }

    const defaults = await guard.step('render default privileges', () =>
      client.query<{ stmt: string }>(
        `SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT ON TABLES TO %I',
                     COALESCE($1::text, current_user), $2::text) AS stmt`,
        [options.migratingRole ?? null, APP_ROLE],
      ),
    );
    for (const { stmt } of defaults.rows) {
      await guard.step('apply default privileges', () => client.query(stmt));
    }

    await guard.step('commit', () => client.query('COMMIT'));
  } catch (error) {
    // Best effort, and never allowed to replace the real error: on a dead connection ROLLBACK can only fail with
    // "not queryable", and ending the session aborts the transaction on the server anyway.
    if (began && !guard.isDead()) {
      await guard.step('rollback', () => client.query('ROLLBACK')).catch(() => undefined);
    }
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}
