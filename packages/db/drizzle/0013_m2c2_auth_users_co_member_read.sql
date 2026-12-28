-- Custom migration (hand-written, M2 spec §4.6, M2c-2): the app role may read the id, name and email of the
-- ACTIVE CO-MEMBERS of the current organisation, and nothing else of auth_users. Kept in its own file so a
-- privilege change is reviewable alone.
--
-- RLS status, stated explicitly: auth_users already has ROW LEVEL SECURITY ENABLED and FORCED (migration 0006)
-- and one policy, auth_role_all (PERMISSIVE, FOR ALL, TO driftguard_auth, USING (true) WITH CHECK (true)).
-- This migration does NOT touch the flags and does NOT touch auth_role_all. It adds exactly one more policy,
-- scoped TO driftguard_app. Policies apply per role: the new one is invisible to driftguard_auth (Better Auth's
-- role, which keeps seeing every user through auth_role_all) and auth_role_all is invisible to the app role.
--
-- 1. Column-level grant (not table level): email_verified, image, created_at and updated_at stay unreadable, and
--    so does `SELECT *`. No INSERT/UPDATE/DELETE: the app role never writes auth_users.
--
-- 2. Co-member policy, SELECT only. It fails closed: with no tenant set, app_current_org() is NULL, the
--    comparison is never true and no row is visible. A soft-removed membership (removed_at IS NOT NULL) grants
--    no visibility, so a removed member disappears from the next read.

GRANT SELECT ("id", "name", "email") ON "auth_users" TO driftguard_app;--> statement-breakpoint
CREATE POLICY "auth_users_co_member" ON "auth_users" AS PERMISSIVE FOR SELECT TO driftguard_app USING (
  EXISTS (
    SELECT 1 FROM "memberships" m
    WHERE m."user_id" = "auth_users"."id"
      AND m."org_id" = app_current_org()
      AND m."removed_at" IS NULL
  )
);
