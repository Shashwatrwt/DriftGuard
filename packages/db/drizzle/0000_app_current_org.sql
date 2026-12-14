-- Custom migration (hand-written, spec §6 / D20). Must run before the generated schema migration,
-- because the tenant_isolation policies reference it.
--
-- The tenant id for the current transaction. withTenant() sets 'app.org_id' with
-- set_config(..., is_local => true), so the value lives only until the transaction ends.
-- With no tenant set, current_setting(..., true) is NULL (V7); NULLIF additionally turns an empty string
-- (possible after a transaction-local setting has been used on a connection, V8) into NULL, so
-- "org_id = app_current_org()" is never true and queries return zero rows (fail closed).
-- A non-uuid value raises 22P02 (also fail closed). STABLE: constant within one statement.
CREATE FUNCTION public.app_current_org() RETURNS uuid
  LANGUAGE sql
  STABLE
  AS $$ SELECT NULLIF(current_setting('app.org_id', true), '')::uuid $$;
