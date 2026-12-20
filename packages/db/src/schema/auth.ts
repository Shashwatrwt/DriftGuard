import { index, pgTable, boolean, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { createdAt } from './common.js';

/**
 * Better Auth's four tables (M2 spec §3.1), written from the v1.7.31 field lists and compared with the real
 * `auth generate` output (docs/results/m2a1-auth-generate.md). Export identifiers, column names, unique
 * constraints and index names are the generator's. Three deliberate deviations, listed in the spec amendment
 * of 2026-12-20 and in ADR 0015:
 *   1. `uuid` ids and `user_id` foreign keys, no database default (UUIDv7 comes from Better Auth's
 *      `advanced.database.generateId`); the generator emits `text` when generateId is a function.
 *   2. `timestamptz` instead of `timestamp` (M1 convention 5).
 *   3. `ON DELETE CASCADE` on the two `user_id` foreign keys (as generated); M1 D5 is RESTRICT. The exception
 *      is declared in GLOBAL_TABLES (test/harness/tables.ts).
 *
 * These tables are global: no org_id, no tenant policy. RLS on auth_users, the three-role grants and the
 * REVOKE from driftguard_app are in the hand-written migration 0006 (Drizzle cannot express FORCE, and keeping
 * policies out of this file keeps it comparable with the generator). Never export this file from the package
 * root: it is reachable only through the `@driftguard/db/auth-schema` subpath (src/auth-schema.ts).
 */
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull();

// Generated without a database default (the generator emits none for sessions/accounts); the application
// always supplies the value, and a row with a missing updated_at is a bug, not something to paper over.
const updatedAtNoDefault = () =>
  timestamp('updated_at', { withTimezone: true })
    .$onUpdate(() => new Date())
    .notNull();

const tz = (name: string) => timestamp(name, { withTimezone: true });

export const auth_users = pgTable('auth_users', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  image: text('image'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const auth_sessions = pgTable(
  'auth_sessions',
  {
    id: uuid('id').primaryKey(),
    expiresAt: tz('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAtNoDefault(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: uuid('user_id')
      .notNull()
      .references(() => auth_users.id, { onDelete: 'cascade' }),
  },
  (table) => [index('auth_sessions_userId_idx').on(table.userId)],
);

export const auth_accounts = pgTable(
  'auth_accounts',
  {
    id: uuid('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => auth_users.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: tz('access_token_expires_at'),
    refreshTokenExpiresAt: tz('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: createdAt(),
    updatedAt: updatedAtNoDefault(),
  },
  (table) => [index('auth_accounts_userId_idx').on(table.userId)],
);

export const auth_verifications = pgTable(
  'auth_verifications',
  {
    id: uuid('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: tz('expires_at').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index('auth_verifications_identifier_idx').on(table.identifier)],
);
