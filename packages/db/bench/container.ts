import { randomBytes } from 'node:crypto';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';

import { bootstrap } from '../src/bootstrap/bootstrap.js';
import { runMigrations } from '../src/migrate/migrate.js';
import { APP_ROLE } from '../src/roles.js';

/**
 * A disposable Postgres 17 for one benchmark run (Testcontainers). The image and server settings are the
 * ones the tests use (`postgres:17-alpine`, no flags changed), so the defaults match docker-compose.yml.
 * The superuser is used here only, to create the NOSUPERUSER BYPASSRLS owner and the database.
 */
const OWNER = 'driftguard_owner';
const DB = 'driftguard_bench';
const START_ATTEMPTS = 3;

export interface Urls {
  app: string;
  owner: string;
  superuser: string;
}

export interface BenchContainer {
  readonly urls: () => Urls;
  /** Restarts the container (empties shared_buffers and the plan cache; the VM page cache survives). */
  restart(): Promise<void>;
  containerId(): string;
  stop(): Promise<void>;
}

const secret = (): string => randomBytes(18).toString('hex');

async function start(password: string, shmBytes: number | undefined) {
  let last: unknown;
  for (let attempt = 1; attempt <= START_ATTEMPTS; attempt++) {
    try {
      const base = new PostgreSqlContainer('postgres:17-alpine')
        .withUsername('postgres')
        .withPassword(password)
        .withStartupTimeout(60_000);
      return await (shmBytes === undefined ? base : base.withSharedMemorySize(shmBytes)).start();
    } catch (error) {
      last = error;
      process.stderr.write(
        `[bench] container start ${String(attempt)}/${String(START_ATTEMPTS)} failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

export async function startBenchContainer(
  options: { shmBytes?: number } = {},
): Promise<BenchContainer> {
  const superPassword = secret();
  const ownerPassword = secret();
  const appPassword = secret();
  const container: StartedPostgreSqlContainer = await start(superPassword, options.shmBytes);

  const urls = (): Urls => {
    const host = container.getHost();
    const port = String(container.getPort());
    return {
      superuser: `postgres://postgres:${superPassword}@${host}:${port}/${DB}`,
      owner: `postgres://${OWNER}:${ownerPassword}@${host}:${port}/${DB}`,
      app: `postgres://${APP_ROLE}:${appPassword}@${host}:${port}/${DB}`,
    };
  };

  const admin = new pg.Client({
    connectionString: urls().superuser.replace(`/${DB}`, '/postgres'),
  });
  await admin.connect();
  try {
    await admin.query(
      `CREATE ROLE ${OWNER} LOGIN NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${ownerPassword}'`,
    );
    await admin.query(`CREATE DATABASE ${DB} OWNER ${OWNER}`);
  } finally {
    await admin.end();
  }
  // The bench never uses the auth role; bootstrap still creates it (migration 0006 grants to it).
  await bootstrap({
    adminUrl: urls().superuser,
    appPassword,
    authPassword: secret(),
    migratingRole: OWNER,
  });
  await runMigrations(urls().owner);

  return {
    urls,
    async restart() {
      await container.restart({ timeout: 30 });
      // Wait until the server answers on the (possibly new) mapped port.
      for (let i = 0; i < 120; i++) {
        const probe = new pg.Client({ connectionString: urls().owner });
        try {
          await probe.connect();
          await probe.query('SELECT 1');
          await probe.end();
          return;
        } catch {
          await probe.end().catch(() => undefined);
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      throw new Error('Postgres did not accept connections within 60 s of a restart');
    },
    containerId: () => container.getId(),
    async stop() {
      await container.stop({ remove: true, removeVolumes: true });
    },
  };
}

/** Settings the report must record (spec §9.2). Read with the owner role. */
export const SETTING_NAMES = [
  'shared_buffers',
  'work_mem',
  'maintenance_work_mem',
  'effective_cache_size',
  'random_page_cost',
  'seq_page_cost',
  'effective_io_concurrency',
  'jit',
  'max_parallel_workers_per_gather',
  'max_parallel_workers',
  'max_worker_processes',
  'parallel_setup_cost',
  'max_wal_size',
  'synchronous_commit',
  'fsync',
  'default_statistics_target',
  'autovacuum',
  'plan_cache_mode',
  'max_connections',
] as const;

export async function readSettings(ownerUrl: string): Promise<Record<string, string>> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const out: Record<string, string> = {};
    const version = await client.query<{ v: string }>('SELECT version() AS v');
    out['version()'] = version.rows[0]?.v ?? '?';
    for (const name of SETTING_NAMES) {
      // current_setting() is the same text SHOW prints ("128MB"); pg_settings.setting is in units of `unit`.
      const r = await client.query<{ value: string }>('SELECT current_setting($1) AS value', [
        name,
      ]);
      out[name] = r.rows[0]?.value ?? '?';
    }
    return out;
  } finally {
    await client.end();
  }
}
