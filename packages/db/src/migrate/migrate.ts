import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

import { createStepGuard } from '../pg-steps.js';

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

/**
 * Applies committed migrations as the connection's role (the owner, never the app role). Drizzle applies
 * all pending files in one transaction (spec V20). Standalone entrypoint only: not run on API start-up.
 *
 * One `pg.Client`, not a one-connection Pool: when `begin` fails, drizzle's pool transaction never releases the
 * checked-out client, so `pool.end()` would wait forever (seen with a dropped connection). A connection error
 * rejects with `runMigrations: step "apply migrations" failed: ...` instead of an unhandled 'error' event.
 */
export async function runMigrations(url: string): Promise<void> {
  const guard = createStepGuard('runMigrations');
  const client = new pg.Client({ connectionString: url });
  client.on('error', guard.onError);
  try {
    await guard.step('connect', () => client.connect());
    await guard.step('apply migrations', () =>
      migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER }),
    );
  } finally {
    await client.end().catch(() => undefined);
  }
}
