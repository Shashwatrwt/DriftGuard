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

/** A fresh UUIDv7, for "unknown org / unknown user" cases. */
export const freshId = (): string => newId();
