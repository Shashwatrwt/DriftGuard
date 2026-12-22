import type { OrgRole } from './enums.js';

/**
 * Every action the API can authorise (M2 spec §4.3). Actions marked reserved in the spec exist now, so M3/M6/M7 only
 * declare routes; no M2 route uses them. The list and the `PERMISSIONS` record below are kept equal by the compiler:
 * an action without a row does not compile (invariant I2).
 */
export const ACTIONS = [
  'org:create',
  'me:read',
  'org:read',
  'org:update',
  'project:read',
  'project:create',
  'project:update',
  'member:read',
  'member:role_change',
  'member:remove',
  'member:leave',
  'member:invite',
  'invitation:revoke',
  'audit:read',
  'dataset:read',
  'dataset:write',
  'agent:read',
  'agent:write',
  'run:read',
  'run:create',
  'run:cancel',
  'token:create',
  'token:read',
  'token:revoke',
] as const;

export type Action = (typeof ACTIONS)[number];

/**
 * Self-scoped actions: any signed-in caller, no org involved (`org:create` also needs a verified email, checked by the
 * route). No org role holds them, so they can never pass through `withMember`, and its `action` parameter is typed
 * `OrgAction`. `me:read` is the action of `GET /api/me`, which the spec's matrix does not name (amendment A1).
 */
export const SELF_ACTIONS = ['org:create', 'me:read'] as const;
export type SelfAction = (typeof SELF_ACTIONS)[number];
export type OrgAction = Exclude<Action, SelfAction>;

const ALL: readonly OrgRole[] = ['owner', 'admin', 'member', 'viewer'];
const OWNER_ADMIN: readonly OrgRole[] = ['owner', 'admin'];
const WRITERS: readonly OrgRole[] = ['owner', 'admin', 'member'];
const NONE: readonly OrgRole[] = [];

/**
 * Role x action (spec §4.3). `Record<Action, ...>`: a missing action is a compile error. Target rules for member
 * changes (an admin may only touch members and viewers, only an owner grants owner) are NOT here: they live in the
 * M2c memberships repository (§4.4), because they depend on the target, not on the role alone.
 */
export const PERMISSIONS: Readonly<Record<Action, readonly OrgRole[]>> = {
  'org:create': NONE,
  'me:read': NONE,
  'org:read': ALL,
  'org:update': OWNER_ADMIN,
  'project:read': ALL,
  'project:create': OWNER_ADMIN,
  'project:update': OWNER_ADMIN,
  'member:read': ALL,
  'member:role_change': OWNER_ADMIN,
  'member:remove': OWNER_ADMIN,
  'member:leave': ALL,
  'member:invite': OWNER_ADMIN,
  'invitation:revoke': OWNER_ADMIN,
  'audit:read': OWNER_ADMIN,
  'dataset:read': ALL,
  'dataset:write': WRITERS,
  'agent:read': ALL,
  'agent:write': WRITERS,
  'run:read': ALL,
  'run:create': WRITERS,
  'run:cancel': WRITERS,
  'token:create': OWNER_ADMIN,
  'token:read': OWNER_ADMIN,
  'token:revoke': OWNER_ADMIN,
};

/**
 * Deny by default at runtime as well as at compile time: an unknown action (a string that slipped past the types),
 * an inherited property name such as `constructor`, or an unknown role is simply `false`.
 */
export function can(role: OrgRole, action: Action): boolean {
  if (!Object.hasOwn(PERMISSIONS, action)) return false;
  return PERMISSIONS[action].includes(role);
}
