-- Custom migration (hand-written, M2 spec §3.1, §3.2, §3.4, ADR 0016). Requires the app role created by
-- `db:bootstrap` (fails with "role does not exist" otherwise), like 0002 and 0006.
--
-- 1. FORCE ROW LEVEL SECURITY on the two new tenant tables (M1 D20: it binds a non-bypass table owner too).

ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- 2. memberships.user_id -> auth_users(id) ON DELETE RESTRICT: the registered exemption to M1 convention 2
--    (composite FKs), because auth_users has no org_id (spec §3.1). Hand-written because declaring it in the Drizzle
--    schema would make schema/tenancy import schema/auth, which only src/auth-schema.ts may do. The name is the
--    generator's convention (compare auth_sessions_user_id_auth_users_id_fk). Pinned by tenant-meta.test.ts.
--    The referential check ignores RLS (V3), so it works for the app role although it has no privilege on auth_users.

ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint

-- 3. Grants of the app role (spec §3.2). SELECT, INSERT are also given by db:bootstrap's default privileges and
--    repeated here on purpose (as in 0002). memberships: soft removal only, so UPDATE on role and the removal columns
--    and nothing else (org_id, user_id, created_* are immutable). audit_events: NO UPDATE at any level, no DELETE.
--    driftguard_auth gets nothing: it has no default privileges and touches no tenant table.

GRANT SELECT, INSERT ON "memberships" TO driftguard_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_events" TO driftguard_app;--> statement-breakpoint
GRANT UPDATE ("role", "removed_at", "removed_by") ON "memberships" TO driftguard_app;--> statement-breakpoint

-- 4. The first-owner guard (spec §3.4, layer 3). RESTRICTIVE policies are ANDed with the permissive tenant_isolation
--    policy, so a row must pass both. It admits an INSERT only when ALL hold:
--      role = 'owner'                       the creator becomes owner, nothing else is insertable
--      user_id = app_current_user()         for the user set by the transaction (app.user_id), not for anyone else
--      orgs row = app_current_org() has created_at = now()
--                                           the org was created in THIS transaction (probe U7: now() is the
--                                           transaction start, which is also the DEFAULT of orgs.created_at)
--      no membership of the org exists yet  the first owner only. PostgreSQL 17 accepts this self-reference
--                                           (no 42P17, docs/results/m2b1-probes.md); the subquery runs under the
--                                           caller's RLS, so it sees only the current org's rows.
--    A missing app.user_id or app.org_id gives NULL, so the check is false (fail closed). It stops code bugs, not a
--    process that sets the settings itself (spec §3.4 "honest limit"). M6 amends it for invitation acceptance.

CREATE POLICY "first_owner_guard" ON "memberships" AS RESTRICTIVE FOR INSERT TO driftguard_app
  WITH CHECK (
    role = 'owner'
    AND user_id = app_current_user()
    AND EXISTS (SELECT 1 FROM orgs o WHERE o.id = app_current_org() AND o.created_at = now())
    AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = app_current_org())
  );
