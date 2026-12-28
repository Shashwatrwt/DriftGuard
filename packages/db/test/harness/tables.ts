/**
 * The nine M1 tenant tables, in dependency order. `seedOrg` seeds exactly one row in each, and the M1 privilege
 * snapshot is parsed from M1_SPEC.md, so tests that assert "one seeded row per table" iterate this list.
 */
export const M1_TABLES = [
  'orgs',
  'projects',
  'datasets',
  'cases',
  'agents',
  'agent_versions',
  'runs',
  'run_attempts',
  'results',
] as const;

/** The two M2b-1 tenant tables (M2 spec §3.3). `seedOrg` does not seed them: see seedUser/seedMember. */
export const M2_TENANT_TABLES = ['memberships', 'audit_events'] as const;

/** Every tenant table. A new tenant table must be added here (meta-tests enforce it). */
export const TABLES = [...M1_TABLES, ...M2_TENANT_TABLES] as const;

export type TableName = (typeof TABLES)[number];
export type M1TableName = (typeof M1_TABLES)[number];

/**
 * Foreign keys from a TENANT table to a GLOBAL table (ADR 0016). M1 convention 2 says every tenant FK is composite
 * with org_id first; auth_users has no org_id, so `memberships.user_id` is the one registered exemption (spec §3.1).
 * Pinned exactly by tenant-meta.test.ts: any other tenant-to-global FK, or a changed action, fails.
 */
export const TENANT_GLOBAL_FKS: Readonly<Record<string, readonly string[]>> = {
  memberships: ['user_id->auth_users(id) ON DELETE RESTRICT'],
};

/** Policies a tenant table carries IN ADDITION to `tenant_isolation`, by exact name. */
export const TENANT_EXTRA_POLICIES: Readonly<Record<string, readonly string[]>> = {
  memberships: ['first_owner_guard'],
};

export interface GlobalTable {
  /** Why this table has no org_id. Required: an exemption from tenancy is a decision, not a default. */
  justification: string;
  /** `forced`: RLS enabled and FORCEd. `off`: neither; protection is by privileges only. */
  rls: 'forced' | 'off';
  /** Exact policy names on the table (none for `off`). */
  policies: readonly string[];
  /** Every foreign key the table owns, as `column->parent(column) ON DELETE ACTION`. Anything else fails. */
  foreignKeys: readonly string[];
}

/**
 * Tables without an org_id (M2 spec §3.1, ADR 0015). The tenant meta-tests exempt exactly these from the tenant
 * rules and check each one against its declaration here; a table that has no org_id and is not listed fails CI.
 * Adding a table here is a reviewed decision: write the justification and the privilege snapshot row first.
 */
export const GLOBAL_TABLES = {
  auth_users: {
    justification:
      'Identity is global: one person can belong to several orgs (memberships link them, M2b). Protected by RLS ' +
      'for the roles that may read it: driftguard_auth (auth_role_all, every user) and, since M2c-2 (migration 0013), ' +
      'driftguard_app (auth_users_co_member, only active co-members of the current org, columns id, name, email).',
    rls: 'forced',
    policies: ['auth_role_all', 'auth_users_co_member'],
    foreignKeys: [],
  },
  auth_sessions: {
    justification:
      'Better Auth session rows (plaintext tokens at rest). Global because a session belongs to a user, not an org. ' +
      'Protected by privileges: driftguard_app has none. CASCADE is an exception to M1 D5 (RESTRICT): a deleted user ' +
      'takes their sessions along, and only the owner role can delete users.',
    rls: 'off',
    policies: [],
    foreignKeys: ['user_id->auth_users(id) ON DELETE CASCADE'],
  },
  auth_accounts: {
    justification:
      'Better Auth credential rows (password hash). Global because credentials belong to a user, not an org. ' +
      'Protected by privileges: driftguard_app has none. CASCADE as for auth_sessions.',
    rls: 'off',
    policies: [],
    foreignKeys: ['user_id->auth_users(id) ON DELETE CASCADE'],
  },
  auth_verifications: {
    justification:
      'Better Auth one-time tokens (email verification, reset), keyed by an identifier, not by a user or an org. ' +
      'Protected by privileges: driftguard_app has none.',
    rls: 'off',
    policies: [],
    foreignKeys: [],
  },
} as const satisfies Record<string, GlobalTable>;

export type GlobalTableName = keyof typeof GLOBAL_TABLES;

export const GLOBAL_TABLE_NAMES = Object.keys(GLOBAL_TABLES) as GlobalTableName[];

/** Every table expected in `public`, tenant and global. */
export const ALL_TABLES: readonly string[] = [...TABLES, ...GLOBAL_TABLE_NAMES];
