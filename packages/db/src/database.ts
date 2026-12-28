import pg from 'pg';

import {
  DEFAULT_MEMBER_LOCK_TIMEOUT_MS,
  MAX_MEMBER_LOCK_TIMEOUT_MS,
  MIN_MEMBER_LOCK_TIMEOUT_MS,
} from './limits.js';
import { createOrgWithOwner } from './org/create-org-with-owner.js';
import type { CreateOrgWithOwnerResult } from './org/create-org-with-owner.js';
import { buildRepos } from './repo/build-repos.js';
import type { CreateOrgInput, MemberContext, MemberRepos, TenantRepos } from './repo/types.js';
import { withMember as withMemberTx } from './tenant/with-member.js';
import type { WithMemberInput } from './tenant/with-member.js';
import { withTenant as withTenantTx } from './tenant/with-tenant.js';

export interface DatabaseOptions {
  /** Pool size. Every withTenant call holds one connection for the whole transaction. */
  maxConnections?: number | undefined;
  /**
   * How long a member mutation waits for the per-org membership lock before `OrgBusyError` (integer, 1..60000 ms;
   * default 3000). Tests lower it to prove the timeout and raise it for forced schedules.
   */
  memberLockTimeoutMs?: number | undefined;
}

export interface Database {
  /**
   * Runs `fn` in ONE transaction scoped to `orgId`. The transaction stays open until `fn` settles, so `fn`
   * must only do database work through `repos`: no LLM, network or other long-running calls inside it
   * (spec §6, ADR 0009).
   */
  withTenant<T>(orgId: string, fn: (repos: TenantRepos) => Promise<T>): Promise<T>;
  /**
   * The only way for an authenticated caller to reach an org's data (M2 spec §4.1 step 4, I1, I3). In ONE transaction:
   * reads the caller's active membership for `orgId`, then checks `can(role, action)`, then runs `fn`. No membership
   * (or a malformed or unknown org id): `NotFoundError`, identical for all three. Role lacks the action:
   * `ForbiddenError`, and `fn` is never called. Nothing is cached between calls.
   */
  withMember<T>(
    input: WithMemberInput,
    fn: (repos: MemberRepos, member: MemberContext) => Promise<T>,
  ): Promise<T>;
  /**
   * Creates an org and its first owner (membership) plus the `org.created` and `member.added` audit events in one
   * transaction. There is no id parameter: the org id is generated server-side (M2 spec §3.4, ADR 0016).
   * Slug already taken: `ConflictError`.
   */
  createOrgWithOwner(userId: string, input: CreateOrgInput): Promise<CreateOrgWithOwnerResult>;
  close(): Promise<void>;
}

export function createDatabase(connectionString: string, options: DatabaseOptions = {}): Database {
  // `undefined` means "default"; anything else must be a valid value (null, '3000' and NaN are mistakes, not defaults).
  // Typed `unknown` on purpose: `??` would turn a null (a JS caller's mistake) into the default.
  const requested: unknown = options.memberLockTimeoutMs;
  const lockTimeoutMs = requested === undefined ? DEFAULT_MEMBER_LOCK_TIMEOUT_MS : requested;
  if (
    typeof lockTimeoutMs !== 'number' ||
    !Number.isInteger(lockTimeoutMs) ||
    lockTimeoutMs < MIN_MEMBER_LOCK_TIMEOUT_MS ||
    lockTimeoutMs > MAX_MEMBER_LOCK_TIMEOUT_MS
  ) {
    throw new TypeError(
      `memberLockTimeoutMs must be an integer from ${MIN_MEMBER_LOCK_TIMEOUT_MS.toString()} to ${MAX_MEMBER_LOCK_TIMEOUT_MS.toString()}`,
    );
  }
  const pool = new pg.Pool({ connectionString, max: options.maxConnections ?? 10 });
  return {
    withTenant: (orgId, fn) => withTenantTx(pool, orgId, (tx) => fn(buildRepos(tx, orgId))),
    withMember: (input, fn) => withMemberTx(pool, input, fn, { lockTimeoutMs }),
    createOrgWithOwner: (userId, input) => createOrgWithOwner(pool, userId, input),
    close: () => pool.end(),
  };
}
