/** Fixed application role name. Hard-coded in the committed grants (spec r4 §6), so it is not configurable. */
export const APP_ROLE = 'driftguard_app';

/**
 * Fixed identity role name (M2 spec §3.2, ADR 0015): used only by Better Auth, on its own pool. It is the only
 * role with privileges on the auth_* tables and has none on any tenant table. Hard-coded in the committed
 * grants (migration 0006), so it is not configurable.
 */
export const AUTH_ROLE = 'driftguard_auth';
