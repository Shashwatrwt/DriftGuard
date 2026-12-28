import pg from 'pg';

import { newId, seedMember, snapshotAll } from './seed.js';

/**
 * URL-based wrappers over the OWNER-role harness helpers, for tests that may not import `pg` themselves (apps/api,
 * lint-enforced). Each call opens one short-lived connection as `driftguard_owner` (BYPASSRLS). These are NAMED
 * HARNESS EXCEPTIONS (M2 spec §3.4 "honest limit"): the app role cannot add a second member or change a role through
 * any route until M2c, so tests that need a populated org, a removal or a demotion do it here.
 */
async function withOwner<T>(ownerUrl: string, fn: (pool: pg.Pool) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: ownerUrl, max: 1 });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

export type MemberRole = 'owner' | 'admin' | 'member' | 'viewer';

/** Adds a membership (or, with `removed`, an already-removed one). Returns the membership id. */
export function seedMemberByUrl(
  ownerUrl: string,
  orgId: string,
  userId: string,
  role: MemberRole,
  removed = false,
): Promise<string> {
  return withOwner(ownerUrl, (pool) => seedMember(pool, orgId, userId, role, removed));
}

/** Changes the role of the user's ACTIVE membership. Exactly one row must change. */
export function setRoleByUrl(
  ownerUrl: string,
  orgId: string,
  userId: string,
  role: MemberRole,
): Promise<void> {
  return withOwner(ownerUrl, async (pool) => {
    const res = await pool.query(
      'UPDATE memberships SET role = $3 WHERE org_id = $1 AND user_id = $2 AND removed_at IS NULL',
      [orgId, userId, role],
    );
    if (res.rowCount !== 1) throw new Error(`setRoleByUrl changed ${String(res.rowCount)} rows`);
  });
}

/** Soft-removes the user's ACTIVE membership (as the M2c remove path will). Exactly one row must change. */
export function removeMembershipByUrl(
  ownerUrl: string,
  orgId: string,
  userId: string,
): Promise<void> {
  return withOwner(ownerUrl, async (pool) => {
    const res = await pool.query(
      `UPDATE memberships SET removed_at = now(), removed_by = 'harness'
       WHERE org_id = $1 AND user_id = $2 AND removed_at IS NULL`,
      [orgId, userId],
    );
    if (res.rowCount !== 1)
      throw new Error(`removeMembershipByUrl changed ${String(res.rowCount)} rows`);
  });
}

/** Row count and md5 of every listed table through the owner role (N01 / N09 "no writes"). */
export function snapshotByUrl(
  ownerUrl: string,
  tables: readonly string[],
): Promise<Record<string, { rows: number; md5: string }>> {
  return withOwner(ownerUrl, (pool) => snapshotAll(pool, tables));
}

/** The user's session rows as the owner role sees them: expiry and last update only, never the token (probe P-B3). */
export function readSessionsByUrl(
  ownerUrl: string,
  userId: string,
): Promise<{ expiresAt: string; updatedAt: string }[]> {
  return withOwner(ownerUrl, async (pool) => {
    const res = await pool.query<{ e: string; u: string }>(
      `SELECT expires_at::text AS e, updated_at::text AS u FROM auth_sessions
       WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    );
    return res.rows.map((row) => ({ expiresAt: row.e, updatedAt: row.u }));
  });
}

/**
 * Ages the user's sessions: `expires_at = now() + secondsFromNow`. Better Auth refreshes a session once
 * `expires_at - expiresIn + updateAge <= now`, so with the 7 d / 1 d defaults 5 days ahead counts as "older than
 * updateAge". NAMED HARNESS EXCEPTION (owner role): no route of ours can back-date a session. At least one row must change.
 */
export function setSessionExpiryByUrl(
  ownerUrl: string,
  userId: string,
  secondsFromNow: number,
): Promise<number> {
  return withOwner(ownerUrl, async (pool) => {
    const res = await pool.query(
      `UPDATE auth_sessions SET expires_at = now() + make_interval(secs => $2) WHERE user_id = $1`,
      [userId, secondsFromNow],
    );
    if (res.rowCount === null || res.rowCount < 1)
      throw new Error('setSessionExpiryByUrl changed no row');
    return res.rowCount;
  });
}

/**
 * Like `setSessionExpiryByUrl`, but only the user's NEWEST session row (probe: expired-session clean-up must touch
 * the presented row and no other). Exactly one row must change. NAMED HARNESS EXCEPTION (owner role).
 */
export function setNewestSessionExpiryByUrl(
  ownerUrl: string,
  userId: string,
  secondsFromNow: number,
): Promise<void> {
  return withOwner(ownerUrl, async (pool) => {
    const res = await pool.query(
      `UPDATE auth_sessions SET expires_at = now() + make_interval(secs => $2)
       WHERE id = (SELECT id FROM auth_sessions WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1)`,
      [userId, secondsFromNow],
    );
    if (res.rowCount !== 1)
      throw new Error(`setNewestSessionExpiryByUrl changed ${String(res.rowCount)} rows`);
  });
}

/** What `createOrgWithOwner` wrote for one org id, read through the owner role (N08). */
export interface OrgCreationRows {
  readonly orgs: readonly { id: string; slug: string; name: string }[];
  readonly memberships: readonly { userId: string; role: string; createdBy: string }[];
  readonly audit: readonly {
    action: string;
    actor: string;
    targetType: string;
    targetId: string | null;
    details: unknown;
  }[];
}

/** The org row, its memberships and its audit events for `orgId`, ordered by creation. NAMED HARNESS EXCEPTION (owner role). */
export function orgCreationRowsByUrl(ownerUrl: string, orgId: string): Promise<OrgCreationRows> {
  return withOwner(ownerUrl, async (pool) => {
    const orgs = await pool.query<{ id: string; slug: string; name: string }>(
      'SELECT id, slug, name FROM orgs WHERE id = $1',
      [orgId],
    );
    const members = await pool.query<{ user_id: string; role: string; created_by: string }>(
      'SELECT user_id, role, created_by FROM memberships WHERE org_id = $1 ORDER BY id',
      [orgId],
    );
    const audit = await pool.query<{
      action: string;
      actor: string;
      target_type: string;
      target_id: string | null;
      details: unknown;
    }>(
      `SELECT action, actor, target_type, target_id, details FROM audit_events
       WHERE org_id = $1 ORDER BY action, id`, // id is a UUIDv7: same-action events come back in write order
      [orgId],
    );
    return {
      orgs: orgs.rows,
      memberships: members.rows.map((r) => ({
        userId: r.user_id,
        role: r.role,
        createdBy: r.created_by,
      })),
      audit: audit.rows.map((r) => ({
        action: r.action,
        actor: r.actor,
        targetType: r.target_type,
        targetId: r.target_id,
        details: r.details,
      })),
    };
  });
}

/** Rows per audit action across all orgs (N03 "exactly the declared writes"). NAMED HARNESS EXCEPTION (owner role). */
export function auditActionCountsByUrl(ownerUrl: string): Promise<Record<string, number>> {
  return withOwner(ownerUrl, async (pool) => {
    const res = await pool.query<{ action: string; n: number }>(
      'SELECT action, count(*)::int AS n FROM audit_events GROUP BY action',
    );
    return Object.fromEntries(res.rows.map((r) => [r.action, r.n]));
  });
}

/**
 * Sets `auth_users.email_verified` for one user. NAMED HARNESS EXCEPTION (owner role): our configuration never gives
 * an unverified user a session (`requireEmailVerification`), so a test that needs one clears the flag directly.
 * Exactly one row must change.
 */
export function setEmailVerifiedByUrl(
  ownerUrl: string,
  userId: string,
  verified: boolean,
): Promise<void> {
  return withOwner(ownerUrl, async (pool) => {
    const res = await pool.query('UPDATE auth_users SET email_verified = $2 WHERE id = $1', [
      userId,
      verified,
    ]);
    if (res.rowCount !== 1)
      throw new Error(`setEmailVerifiedByUrl changed ${String(res.rowCount)} rows`);
  });
}

/** A fresh UUIDv7, for "unknown org / unknown user" cases. */
export const freshId = (): string => newId();

/**
 * UPDATE LEDGER (M2c-1, N03 "exactly the declared writes" for UPDATEs). A PATCH changes values, not row counts, so the
 * whole-table row count and md5 cannot say how many UPDATE statements ran or which columns they touched. This installs,
 * through the OWNER role, a harness-only schema `dg_test_ledger` with a table and a `SECURITY DEFINER` row trigger on each
 * listed table that records (table, row id, sorted list of changed columns) for every updated row. The app role has no
 * privilege on the schema or the table (it cannot read it, write it or forge an entry); its UPDATE still logs because the
 * function runs as the owner. PostgreSQL checks EXECUTE on a trigger function when the trigger is CREATED (by the owner),
 * not when it fires. NAMED HARNESS EXCEPTION: test-only DDL, never part of a migration.
 */
export const LEDGER_SCHEMA = 'dg_test_ledger';

export function installUpdateLedgerByUrl(
  ownerUrl: string,
  tables: readonly string[],
): Promise<void> {
  return withOwner(ownerUrl, async (pool) => {
    await pool.query(`
      CREATE SCHEMA ${LEDGER_SCHEMA};
      REVOKE ALL ON SCHEMA ${LEDGER_SCHEMA} FROM PUBLIC;
      CREATE TABLE ${LEDGER_SCHEMA}.updates (
        seq bigserial PRIMARY KEY, tbl text NOT NULL, row_id text NOT NULL, changed text[] NOT NULL);
      REVOKE ALL ON ${LEDGER_SCHEMA}.updates FROM PUBLIC;
      CREATE FUNCTION ${LEDGER_SCHEMA}.record() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
        SET search_path = pg_catalog AS $$
      BEGIN
        INSERT INTO ${LEDGER_SCHEMA}.updates (tbl, row_id, changed)
        SELECT TG_TABLE_NAME, NEW.id::text,
               coalesce(array_agg(n.key ORDER BY n.key) FILTER (WHERE n.value IS DISTINCT FROM o.value), '{}')
        FROM jsonb_each(to_jsonb(NEW)) n JOIN jsonb_each(to_jsonb(OLD)) o USING (key);
        RETURN NULL;
      END $$;
    `);
    for (const table of tables) {
      if (!/^[a-z_]+$/.test(table)) throw new Error(`bad table name ${table}`);
      await pool.query(
        `CREATE TRIGGER dg_ledger AFTER UPDATE ON "${table}" FOR EACH ROW EXECUTE FUNCTION ${LEDGER_SCHEMA}.record()`,
      );
    }
  });
}

export interface LedgerEntry {
  readonly table: string;
  readonly rowId: string;
  readonly changed: readonly string[];
}

/** Every recorded UPDATE, oldest first. */
export function readUpdateLedgerByUrl(ownerUrl: string): Promise<LedgerEntry[]> {
  return withOwner(ownerUrl, async (pool) => {
    const res = await pool.query<{ tbl: string; row_id: string; changed: string[] }>(
      `SELECT tbl, row_id, changed FROM ${LEDGER_SCHEMA}.updates ORDER BY seq`,
    );
    return res.rows.map((r) => ({ table: r.tbl, rowId: r.row_id, changed: r.changed }));
  });
}

/** md5 of every row, keyed by the row's `id` (UUIDv7, unique per table), for every listed table. Owner role. */
export function snapshotRowsByUrl(
  ownerUrl: string,
  tables: readonly string[],
): Promise<Record<string, Record<string, string>>> {
  return withOwner(ownerUrl, async (pool) => {
    const out: Record<string, Record<string, string>> = {};
    for (const table of tables) {
      if (!/^[a-z_]+$/.test(table)) throw new Error(`bad table name ${table}`);
      const res = await pool.query<{ k: string; h: string }>(
        `SELECT to_jsonb(t)->>'id' AS k, md5(t::text) AS h FROM "${table}" t`,
      );
      out[table] = Object.fromEntries(res.rows.map((r) => [r.k, r.h]));
    }
    return out;
  });
}
