import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER, runMigrations } from '../../src/migrate/migrate.js';
import { bootstrap } from '../../src/bootstrap/bootstrap.js';
import { ALL_TABLES, createTestDatabase } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * Spec §8.3 "Migrations" (owner-role exception). The empty database is migrated as driftguard_owner
 * (NOSUPERUSER BYPASSRLS), which proves the migrations do not need superuser rights.
 */
let db: TestDb;
let owner: pg.Pool;

beforeAll(async () => {
  db = await createTestDatabase({ template: false });
  await db.bootstrapAndMigrate();
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
});
afterAll(async () => {
  await owner.end();
  await db.drop();
});

describe('migrations', () => {
  it('the owner role is not a superuser', async () => {
    const { rows } = await owner.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows).toEqual([{ rolsuper: false, rolbypassrls: true }]);
  });

  it('apply from empty: the nine tenant and four auth tables exist and every committed migration is recorded', async () => {
    const tables = await owner.query<{ relname: string }>(
      `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'`,
    );
    expect(tables.rows.map((r) => r.relname).sort()).toEqual([...ALL_TABLES].sort());

    const journal = JSON.parse(
      readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as {
      entries: unknown[];
    };
    expect(journal.entries.length).toBeGreaterThan(0);
    const applied = await owner.query<{ n: string }>(
      'SELECT count(*) AS n FROM drizzle.__drizzle_migrations',
    );
    expect(Number(applied.rows[0]?.n)).toBe(journal.entries.length);
  });

  it('migration 0003: the three jsonb size CHECKs are validated and use the 1.5 MiB text limit', async () => {
    const { rows } = await owner.query<{ conname: string; convalidated: boolean; def: string }>(
      `SELECT conname, convalidated, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname LIKE '%\\_size\\_check' ORDER BY conname`,
    );
    expect(rows.map((r) => r.conname)).toEqual([
      'cases_input_size_check',
      'results_details_size_check',
      'run_attempts_output_size_check',
    ]);
    for (const row of rows) {
      expect(row.convalidated, row.conname).toBe(true);
      expect(row.def, row.conname).toContain('<= 1572864');
    }
  });

  it('re-applying is a no-op', async () => {
    const before = await owner.query(
      'SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id',
    );
    await runMigrations(db.ownerUrl);
    const after = await owner.query(
      'SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id',
    );
    expect(after.rows).toEqual(before.rows);
  });

  it('db:bootstrap is idempotent: running it again changes no role attribute (app and auth role)', async () => {
    const roleState = async (): Promise<unknown> =>
      (
        await owner.query(
          `SELECT rolname, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolcanlogin
           FROM pg_roles WHERE rolname IN ('driftguard_app', 'driftguard_auth') ORDER BY rolname`,
        )
      ).rows;
    const defaults = async (): Promise<unknown> =>
      (
        await owner.query(
          'SELECT defaclrole::regrole::text AS role, defaclacl::text AS acl FROM pg_default_acl ORDER BY 1',
        )
      ).rows;
    const [roleBefore, defaultsBefore] = [await roleState(), await defaults()];
    expect(roleBefore).toHaveLength(2);
    await db.bootstrapAndMigrate();
    expect(await roleState()).toEqual(roleBefore);
    expect(await defaults()).toEqual(defaultsBefore);
    // Default privileges name the app role only: the auth role gets explicit grants (migration 0006), never defaults.
    expect(defaultsBefore).toEqual([
      { role: 'driftguard_owner', acl: '{driftguard_app=ar/driftguard_owner}' },
    ]);
  });

  it('db:bootstrap refuses an empty password for either login role, before connecting', async () => {
    const adminUrl = 'postgres://nobody:nobody@127.0.0.1:1/none';
    await expect(bootstrap({ adminUrl, appPassword: '', authPassword: 'x' })).rejects.toThrow(
      'appPassword must not be empty',
    );
    await expect(bootstrap({ adminUrl, appPassword: 'x', authPassword: '' })).rejects.toThrow(
      'authPassword must not be empty',
    );
  });
});
