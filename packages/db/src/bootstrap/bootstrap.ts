import pg from 'pg';

import { APP_ROLE } from '../roles.js';

export interface BootstrapOptions {
  /** Connection with enough rights to create roles (superuser, or CREATEROLE + owner of the database). */
  adminUrl: string;
  /** Password for the app role. Required; never defaulted. */
  appPassword: string;
  /**
   * Role that will run the migrations (creates the tables). Default privileges are per creating role, so
   * they must name it. Defaults to the role of the admin connection (dev: the compose superuser).
   */
  migratingRole?: string;
}

/**
 * Idempotent: creates or re-asserts the app role and the default privileges. Run it against the target
 * database before migrations. In real deployments role creation is infrastructure (spec D18).
 */
export async function bootstrap(options: BootstrapOptions): Promise<void> {
  if (options.appPassword === '') throw new Error('appPassword must not be empty');

  const client = new pg.Client({ connectionString: options.adminUrl });
  await client.connect();
  try {
    await client.query('BEGIN');

    // format() with %I / %L quotes identifiers and literals server-side: no string splicing in JS.
    const role = await client.query<{ exists: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists',
      [APP_ROLE],
    );
    const verb = role.rows[0]?.exists === true ? 'ALTER' : 'CREATE';
    const statements = await client.query<{ stmt: string }>(
      `SELECT stmt FROM unnest(ARRAY[
         format('%s ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L',
                $1::text, $2::text, $3::text),
         format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), $2::text),
         'REVOKE CREATE ON SCHEMA public FROM PUBLIC',
         format('GRANT USAGE ON SCHEMA public TO %I', $2::text),
         format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT ON TABLES TO %I',
                COALESCE($4::text, current_user), $2::text)
       ]) AS stmt`,
      [verb, APP_ROLE, options.appPassword, options.migratingRole ?? null],
    );
    for (const { stmt } of statements.rows) await client.query(stmt);

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}
