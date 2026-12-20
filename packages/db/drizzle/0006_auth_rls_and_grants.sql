-- Custom migration (hand-written, M2 spec §3.1 / §3.2, ADR 0015): RLS on auth_users, the REVOKE from the app
-- role, and the grants of the new driftguard_auth role. Requires the roles created by `db:bootstrap`
-- (driftguard_app and driftguard_auth); this fails with "role does not exist" if bootstrap has not run.
--
-- 1. REVOKE first. `db:bootstrap` runs ALTER DEFAULT PRIVILEGES ... GRANT SELECT, INSERT ON TABLES TO
--    driftguard_app (M1 V12), so the four tables created by migration 0005 were handed to the app role at
--    creation. The app role must hold NO privilege on auth_sessions (plaintext tokens), auth_accounts (password
--    hash) or auth_verifications, and none on auth_users until M2c adds its column-level SELECT and the
--    co-member policy (spec §9, M2a-1 row). Without this statement a tenant-code bug could read session tokens.

REVOKE ALL ON "auth_users" FROM driftguard_app;--> statement-breakpoint
REVOKE ALL ON "auth_sessions" FROM driftguard_app;--> statement-breakpoint
REVOKE ALL ON "auth_accounts" FROM driftguard_app;--> statement-breakpoint
REVOKE ALL ON "auth_verifications" FROM driftguard_app;--> statement-breakpoint

-- 2. RLS on auth_users only (spec §3.1: the other three are protected by privileges). FORCE as in M1 D20, so a
--    non-bypass table owner is bound too. The auth role sees every user (it must look users up by email before
--    anyone is signed in), expressed as an explicit policy rather than by bypassing RLS. Any other role with a
--    SELECT grant (the app role from M2c) sees no row until its own policy is added.

ALTER TABLE "auth_users" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "auth_users" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "auth_role_all" ON "auth_users" AS PERMISSIVE FOR ALL TO driftguard_auth USING (true) WITH CHECK (true);--> statement-breakpoint

-- 3. Grants of driftguard_auth (spec §3.2), table level and explicit; there are no default privileges for this
--    role. No TRUNCATE, REFERENCES or TRIGGER anywhere. No DELETE on auth_users or auth_accounts (only the owner
--    role removes a user). The final column-level lists are fixed in M2a-2 (probe U8).

GRANT SELECT, INSERT, UPDATE ON "auth_users" TO driftguard_auth;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "auth_sessions" TO driftguard_auth;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "auth_accounts" TO driftguard_auth;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "auth_verifications" TO driftguard_auth;
