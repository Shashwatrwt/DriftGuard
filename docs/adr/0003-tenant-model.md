# ADR 0003: Tenant model: composite keys, RLS, roles and privileges

Status: accepted (M1a). Spec: `docs/M1_SPEC.md` §2, §6, D1, D17, D18 (r4).

## Context

DriftGuard is multi-tenant: one organisation must never read or change another's evals. Application-level
`WHERE org_id = $1` filters alone fail silently the day someone forgets one.

## Decision

Three layers, so a mistake in one is caught by another:

1. **Structure.** `orgs.id` is the tenant. Every other table has `org_id uuid NOT NULL` and a composite
   primary key `(org_id, id)`; every reference is a composite foreign key `(org_id, parent_id)` to
   `parent(org_id, id)`, `ON DELETE RESTRICT`. A cross-tenant reference is rejected as a missing parent.
2. **Row-level security, enabled and forced.** One policy `tenant_isolation` per table, `USING` and
   `WITH CHECK` on `org_id = app_current_org()` (`id = …` on `orgs`). `app_current_org()` is
   `NULLIF(current_setting('app.org_id', true), '')::uuid`, so with no tenant set a query returns zero rows.
3. **A restricted role.** The application connects as `driftguard_app`: `NOSUPERUSER NOBYPASSRLS NOCREATEDB
NOCREATEROLE`, owns nothing, no `CREATE`. It has **no `DELETE`, `TRUNCATE` or `REFERENCES`**, and **no
   table-level `UPDATE`**: every `UPDATE` is column-level, so `id`, `org_id`, `slug`, content and manifest
   columns are immutable to it. A test compares the whole privilege matrix to a snapshot derived from the spec.

The tenant is set per transaction with `set_config('app.org_id', $1, true)` (transaction-local) by
`withTenant`. Never a session-level `SET` or `set_config(..., false)`: that survives on a pooled connection
and leaks the tenant to the next borrower. Tests P1–P6 and a source guard enforce this.

Roles are created by an idempotent `db:bootstrap` script, not by compose init scripts (they run only on an
empty volume) or by migrations (managed databases may not grant `CREATEROLE`). The role name is fixed
(`driftguard_app`) because committed migration SQL cannot read environment variables.

## Observed behaviour that the design depends on

- After a transaction-local `set_config`, a later `current_setting('app.org_id', true)` on the same
  connection returns the **empty string**, not NULL (test P1, Postgres 17). This is undocumented, which is why
  `NULLIF` is kept and the behaviour is pinned by a test.
- `FORCE ROW LEVEL SECURITY` only matters for a non-superuser, non-`BYPASSRLS` table owner. The app role
  owns nothing, so removing `FORCE` changes no app-role behaviour; the catalog test guards it structurally.

## Dev/test difference

Tests and CI migrate as `driftguard_owner` (`NOSUPERUSER BYPASSRLS`), created by the test harness. Local dev
migrates as the compose superuser, because the Postgres image creates only that role. A migration that works
as `driftguard_owner` also works as a superuser, so CI is the check that counts.

## Rejected alternatives

- **Application-only filtering:** one forgotten filter is a data leak.
- **Session-level `SET`:** leaks across pooled connections.
- **`PK(id)` plus `UNIQUE(org_id, id)`:** two indexes on the largest tables, and the FK would not need to
  include `org_id`, so cross-tenant references would be possible.

## Consequences and limits

- Every query runs in a transaction and every job must set a tenant.
- RLS protects against a missing filter, not against a caller passing the wrong `orgId` to `withTenant`;
  that is authorisation (M2).
- The same-project rule is not structural; it is enforced by the repository, an audit query and tests (M1b,
  ADR 0007).
