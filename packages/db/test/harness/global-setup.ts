import { randomBytes } from 'node:crypto';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import type { TestProject } from 'vitest/node';

import { bootstrap } from '../../src/bootstrap/bootstrap.js';
import { runMigrations } from '../../src/migrate/migrate.js';
import { OWNER_ROLE, TEMPLATE_DB, urlFor } from './test-db.js';
import type { PgHarness } from './types.js';

const secret = (): string => randomBytes(18).toString('hex');

/**
 * One Postgres 17 container per run. The container superuser is used here only: it creates the
 * NOSUPERUSER BYPASSRLS owner role, bootstraps roles, and migrates (as the owner) into a template DB.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const harness: Pick<
    PgHarness,
    'superPassword' | 'ownerPassword' | 'appPassword' | 'authPassword'
  > = {
    superPassword: secret(),
    ownerPassword: secret(),
    appPassword: secret(),
    authPassword: secret(),
  };

  const container = await new PostgreSqlContainer('postgres:17-alpine')
    .withUsername('postgres')
    .withPassword(harness.superPassword)
    .start();
  const full: PgHarness = { ...harness, host: container.getHost(), port: container.getPort() };

  const admin = new pg.Client({ connectionString: urlFor(full, 'postgres', 'postgres') });
  await admin.connect();
  try {
    await admin.query(
      `CREATE ROLE ${OWNER_ROLE} LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${full.ownerPassword}'`,
    );
    await admin.query(`CREATE DATABASE ${TEMPLATE_DB} OWNER ${OWNER_ROLE}`);
  } finally {
    await admin.end();
  }

  // No cluster bootstrap lock needed: global setup finishes before any test file starts, so nothing else can be
  // bootstrapping this container yet (test files serialise through TestDb.bootstrap, see bootstrap-lock.ts).
  await bootstrap({
    adminUrl: urlFor(full, 'postgres', TEMPLATE_DB),
    appPassword: full.appPassword,
    authPassword: full.authPassword,
    migratingRole: OWNER_ROLE,
  });
  await runMigrations(urlFor(full, OWNER_ROLE, TEMPLATE_DB));

  project.provide('pgHarness', full);
  return async () => {
    await container.stop();
  };
}
