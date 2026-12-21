-- Custom migration (hand-written, M2 spec §3.4, ADR 0016). Must run before anything that references it.
--
-- The caller's user id for the current transaction, the identity counterpart of app_current_org(). It is set
-- with set_config('app.user_id', ..., is_local => true) by withTenantUser() only (src/tenant/with-tenant.ts), so
-- it lives until the transaction ends and cannot outlive it on a pooled connection (N25).
-- Same fail-closed semantics as app_current_org(): unset gives NULL (V7), an empty string left behind by an
-- earlier transaction-local setting (V8) is turned into NULL by NULLIF, and a non-uuid value raises 22P02.
-- "user_id = app_current_user()" is therefore never true when no user is set. STABLE: constant per statement.
CREATE FUNCTION public.app_current_user() RETURNS uuid
  LANGUAGE sql
  STABLE
  AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;
