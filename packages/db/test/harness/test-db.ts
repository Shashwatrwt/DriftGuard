import { randomBytes } from 'node:crypto';

import pg from 'pg';
import { inject } from 'vitest';

import { bootstrap } from '../../src/bootstrap/bootstrap.js';
import { runMigrations } from '../../src/migrate/migrate.js';
import { APP_ROLE } from '../../src/roles.js';
import type { PgHarness } from './types.js';

export const OWNER_ROLE = 'driftguard_owner';
export const TEMPLATE_DB = 'driftguard_tpl';

export function urlFor(h: PgHarness, role: string, database: string): string {
  const password =
    role === 'postgres' ? h.superPassword : role === OWNER_ROLE ? h.ownerPassword : h.appPassword;
  return `postgres://${role}:${password}@${h.host}:${String(h.port)}/${database}`;
}

export interface TestDb {
  name: string;
  /** driftguard_app: what every test body uses unless it is a named owner-role exception. */
  appUrl: string;
  /** driftguard_owner (NOSUPERUSER BYPASSRLS): migration, tamper simulation and lifecycle exceptions only. */
  ownerUrl: string;
  /** Roles are cluster-wide; this runs bootstrap + migrations on an EMPTY database (migration test). */
  bootstrapAndMigrate(): Promise<void>;
  drop(): Promise<void>;
}

/**
 * Creates a database for one test file. `template: true` (default) clones the migrated template;
 * `false` gives an empty database owned by driftguard_owner. Superuser is used here, never in test bodies.
 */
export async function createTestDatabase(options?: { template?: boolean }): Promise<TestDb> {
  const h = inject('pgHarness');
  const name = `t_${randomBytes(6).toString('hex')}`;
  const useTemplate = options?.template ?? true;

  const admin = new pg.Client({ connectionString: urlFor(h, 'postgres', 'postgres') });
  await admin.connect();
  try {
    await admin.query(
      `CREATE DATABASE ${name} ${useTemplate ? `TEMPLATE ${TEMPLATE_DB}` : ''} OWNER ${OWNER_ROLE}`,
    );
  } finally {
    await admin.end();
  }

  return {
    name,
    appUrl: urlFor(h, APP_ROLE, name),
    ownerUrl: urlFor(h, OWNER_ROLE, name),
    async bootstrapAndMigrate() {
      await bootstrap({
        adminUrl: urlFor(h, 'postgres', name),
        appPassword: h.appPassword,
        migratingRole: OWNER_ROLE,
      });
      await runMigrations(urlFor(h, OWNER_ROLE, name));
    },
    async drop() {
      const dropper = new pg.Client({ connectionString: urlFor(h, 'postgres', 'postgres') });
      await dropper.connect();
      try {
        await dropper.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await dropper.end();
      }
    },
  };
}
