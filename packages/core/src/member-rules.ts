import type { OrgRole } from './enums.js';

/**
 * Member-management target rules (M2 spec §4.4, plus the owner decisions of 2026-12-28), as pure predicates. They
 * depend on the TARGET and the new role, not on the actor's role alone, which is why they are not in the permission
 * matrix. The `memberships` repository calls them AFTER it holds the org lock and has re-read both rows (ADR 0017).
 *
 *   R0  no one changes their own role; remove is never aimed at oneself (leaving is the way out)
 *   R2  an admin may touch only a member or viewer, and assign only member or viewer
 *   R3  only an owner may grant or revoke owner
 *   R4  granting owner or revoking owner needs a fresh session (owner decision: revoking is gated too)
 *   (R5, "not the last owner", needs the database and lives in the repository)
 *
 * Order of evaluation: R0, then the actor's own standing, R2, R3, and only then R4. So an admin who aims at an owner is
 * told `forbidden`, never "re-authenticate", and the answer does not depend on the session.
 */
export type MemberRuleOutcome = 'ok' | 'forbidden' | 'reauth_required';

/** Spec §4.4 / OQ4: the session must be younger than this to grant (or, by owner decision, revoke) owner. */
export const OWNER_REVOKE_GRANT_FRESH_WINDOW_MS = 15 * 60 * 1000;

/**
 * How far in the future a session's creation time may lie before it is treated as stale (fails closed). It covers a
 * small difference between the API's and the database's clock. Design parameter, not measured.
 */
export const SESSION_FUTURE_SKEW_MS = 60 * 1000;

/**
 * Roles that see co-members' email addresses (owner decision of 2026-12-28: the others see names only). Kept equal to the
 * roles holding `member:role_change` by a test, so a matrix change forces a conscious decision here.
 */
export const EMAIL_VISIBLE_ROLES: readonly OrgRole[] = ['owner', 'admin'];

export interface FreshSessionOptions {
  readonly windowMs?: number;
  readonly futureSkewMs?: number;
}

/**
 * Is a session created at `createdAt` fresh at `now`? Fresh means: at most `windowMs` old (inclusive) and at most
 * `futureSkewMs` in the future (inclusive). Everything else, including an invalid date, is stale: it fails closed.
 */
export function isFreshSession(
  createdAt: Date,
  now: Date,
  options: FreshSessionOptions = {},
): boolean {
  const windowMs = options.windowMs ?? OWNER_REVOKE_GRANT_FRESH_WINDOW_MS;
  const futureSkewMs = options.futureSkewMs ?? SESSION_FUTURE_SKEW_MS;
  const age = now.getTime() - createdAt.getTime();
  if (Number.isNaN(age)) return false;
  return age >= -futureSkewMs && age <= windowMs;
}

const LOW: readonly OrgRole[] = ['member', 'viewer'];

export interface RoleChangeCheck {
  readonly actor: OrgRole;
  /** The target's CURRENT role. */
  readonly target: OrgRole;
  /** The role being assigned. */
  readonly to: OrgRole;
  readonly self: boolean;
  /** Result of `isFreshSession` for the caller's session. */
  readonly fresh: boolean;
}

export function checkRoleChange(input: RoleChangeCheck): MemberRuleOutcome {
  const { actor, target, to, self, fresh } = input;
  if (self) return 'forbidden'; // R0
  if (actor === 'member' || actor === 'viewer') return 'forbidden';
  if (actor === 'admin' && (!LOW.includes(target) || !LOW.includes(to))) return 'forbidden'; // R2
  const touchesOwner = target === 'owner' || to === 'owner';
  if (touchesOwner && actor !== 'owner') return 'forbidden'; // R3
  if (touchesOwner && !fresh) return 'reauth_required'; // R4
  return 'ok';
}

export interface RemovalCheck {
  readonly actor: OrgRole;
  readonly target: OrgRole;
  readonly self: boolean;
  readonly fresh: boolean;
}

export function checkRemoval(input: RemovalCheck): MemberRuleOutcome {
  const { actor, target, self, fresh } = input;
  if (self) return 'forbidden'; // R0 (owner decision: use leave)
  if (actor === 'member' || actor === 'viewer') return 'forbidden';
  if (actor === 'admin' && !LOW.includes(target)) return 'forbidden'; // R2
  if (target === 'owner' && actor !== 'owner') return 'forbidden'; // R3
  if (target === 'owner' && !fresh) return 'reauth_required'; // R4
  return 'ok';
}
