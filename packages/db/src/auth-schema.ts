// Entry point of the `@driftguard/db/auth-schema` subpath (M2 spec §3.1). Better Auth's Drizzle schema is
// importable only by packages/auth (enforced by ESLint from M2a-2). It is deliberately NOT part of the package
// root or of schema/index.ts: the M1 rule "no raw schema export" stands for every tenant table.
export { auth_accounts, auth_sessions, auth_users, auth_verifications } from './schema/auth.js';
