import { randomBytes } from 'node:crypto';

import pg from 'pg';
import { inject } from 'vitest';

import { bootstrap } from '../../src/bootstrap/bootstrap.js';
import { runAudit } from '../../src/audit/audit.js';
import type { AuditViolation } from '../../src/audit/audit.js';
import { runMigrations } from '../../src/migrate/migrate.js';
import { APP_ROLE, AUTH_ROLE } from '../../src/roles.js';
import { withApplicationName, withClusterBootstrapLock } from './bootstrap-lock.js';
import type { PgHarness } from './types.js';

export const OWNER_ROLE = 'driftguard_owner';
export const TEMPLATE_DB = 'driftguard_tpl';

export function urlFor(h: PgHarness, role: string, database: string): string {
  const passwords: Record<string, string> = {
    postgres: h.superPassword,
    [OWNER_ROLE]: h.ownerPassword,
    [APP_ROLE]: h.appPassword,
    [AUTH_ROLE]: h.authPassword,
  };
  const password = passwords[role];
  if (password === undefined) throw new Error(`urlFor: no password known for role ${role}`);
  return `postgres://${role}:${password}@${h.host}:${String(h.port)}/${database}`;
}

export interface TestDb {
  name: string;
  /** driftguard_app: what every test body uses unless it is a named owner-role exception. */
  appUrl: string;
  /** driftguard_owner (NOSUPERUSER BYPASSRLS): migration, tamper simulation and lifecycle exceptions only. */
  ownerUrl: string;
  /** driftguard_auth (M2 spec §3.2): the identity role. Only the auth-role privilege tests connect with it. */
  authUrl: string;
  /** Roles are cluster-wide; this runs bootstrap + migrations on an EMPTY database (migration test). */
  bootstrapAndMigrate(): Promise<void>;
  /**
   * Runs `bootstrap()` alone against this database. `serialise` asks for the cluster-wide bootstrap lock (see
   * withClusterBootstrapLock); `applicationName` is put on the connection(s) so a test can find and wait on them.
   */
  bootstrap(options?: { serialise?: boolean; applicationName?: string }): Promise<void>;
  /**
   * FORCE behavioural test only (spec §14): gives ownership of every public table to a fresh
   * NOSUPERUSER NOBYPASSRLS login role and returns its URL. Done with the harness superuser; the role is
   * dropped with the database.
   */
  makeNonBypassOwner(): Promise<{ role: string; url: string }>;
  /**
   * Tamper-simulation files only. Declares that this file deliberately leaves rule violations behind, with a
   * reason. `drop()` then fails if db:audit finds NOTHING to allow (a stale or vacuous declaration).
   * Throws on an empty reason.
   */
  allowAuditViolations(reason: string): void;
  /**
   * SP5 guard: runs db:audit on this database and fails if it reports any violation that was not declared
   * with allowAuditViolations; then drops the database (always).
   */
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

  const extraRoles: string[] = [];
  let allowReason: string | undefined;
  let ownershipMoved = false;

  async function auditGuard(): Promise<Error | undefined> {
    // The audit needs a BYPASSRLS role. After makeNonBypassOwner the owner role no longer owns the tables
    // (and has no grants), so harness code falls back to the container superuser.
    const url = ownershipMoved ? urlFor(h, 'postgres', name) : urlFor(h, OWNER_ROLE, name);
    const probe = new pg.Client({ connectionString: url });
    await probe.connect();
    let migrated: boolean;
    try {
      const res = await probe.query<{ t: string | null }>(
        "SELECT to_regclass('public.run_attempts') AS t",
      );
      migrated = res.rows[0]?.t != null;
    } finally {
      await probe.end();
    }
    if (!migrated) return undefined; // an empty database (migration test) has nothing to audit
    const violations: AuditViolation[] = await runAudit(url);
    const summary = violations
      .slice(0, 10)
      .map((v) => `${v.rule} ${v.table} ${v.id}`)
      .join('; ');
    if (allowReason === undefined) {
      return violations.length === 0
        ? undefined
        : new Error(
            `SP5 guard: db:audit found ${String(violations.length)} violation(s): ${summary}`,
          );
    }
    return violations.length > 0
      ? undefined
      : new Error(
          `SP5 guard: allowAuditViolations(${JSON.stringify(allowReason)}) was declared but db:audit found nothing to allow`,
        );
  }

  return {
    name,
    appUrl: urlFor(h, APP_ROLE, name),
    ownerUrl: urlFor(h, OWNER_ROLE, name),
    authUrl: urlFor(h, AUTH_ROLE, name),
    async bootstrapAndMigrate() {
      await runBootstrap({ serialise: true });
      await runMigrations(urlFor(h, OWNER_ROLE, name));
    },
    async bootstrap(options) {
      await runBootstrap(options ?? {});
    },
    allowAuditViolations(reason) {
      if (reason.trim() === '') throw new Error('allowAuditViolations needs a non-empty reason');
      allowReason = reason;
    },
    async makeNonBypassOwner() {
      ownershipMoved = true;
      const role = `t_fo_${randomBytes(5).toString('hex')}`;
      const password = randomBytes(12).toString('hex');
      const sup = new pg.Client({ connectionString: urlFor(h, 'postgres', name) });
      await sup.connect();
      try {
        await sup.query(
          `CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}'`,
        );
        extraRoles.push(role);
        const tables = await sup.query<{ tablename: string }>(
          "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
        );
        for (const t of tables.rows)
          await sup.query(`ALTER TABLE public.${t.tablename} OWNER TO ${role}`);
        await sup.query(`GRANT ALL ON SCHEMA public TO ${role}`);
      } finally {
        await sup.end();
      }
      return { role, url: `postgres://${role}:${password}@${h.host}:${String(h.port)}/${name}` };
    },
    async drop() {
      let failure: Error | undefined;
      try {
        failure = await auditGuard();
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
      } finally {
        await dropDatabase();
      }
      if (failure !== undefined) throw failure;
    },
  };

  async function runBootstrap(options: {
    serialise?: boolean;
    applicationName?: string;
  }): Promise<void> {
    const run = (): Promise<void> =>
      bootstrap({
        adminUrl: withApplicationName(urlFor(h, 'postgres', name), options.applicationName),
        appPassword: h.appPassword,
        authPassword: h.authPassword,
        migratingRole: OWNER_ROLE,
      });
    // Roles are cluster-wide and bootstrap()'s own lock is per database: test files run in parallel, each with
    // its own database, so they take turns here (docs/adr/0019-bootstrap-serialisation.md).
    if (options.serialise === true) {
      await withClusterBootstrapLock(h, run, options.applicationName);
    } else {
      await run();
    }
  }

  async function dropDatabase(): Promise<void> {
    const dropper = new pg.Client({ connectionString: urlFor(h, 'postgres', 'postgres') });
    await dropper.connect();
    try {
      // Let graceful disconnects (pool.end()) finish first: forcing the drop while a backend is still
      // reading its Terminate message makes the server send a 57P01 FATAL to an already-closed client,
      // which node-postgres reports as an unhandled 'error' event.
      for (let i = 0; i < 40; i++) {
        const { rows } = await dropper.query<{ n: string }>(
          'SELECT count(*) AS n FROM pg_stat_activity WHERE datname = $1',
          [name],
        );
        if (Number(rows[0]?.n) === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await dropper.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      for (const role of extraRoles) await dropper.query(`DROP ROLE IF EXISTS ${role}`);
    } finally {
      await dropper.end();
    }
  }
}
