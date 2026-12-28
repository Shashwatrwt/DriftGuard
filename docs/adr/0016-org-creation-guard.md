# ADR 0016: org creation cannot add a member to an existing org (first-owner guard)

Status: accepted (M2b-1). Spec: `docs/M2_SPEC.md` §2 T5, §3.1, §3.3, §3.4, §7, D-M2-8, OQ10. Evidence:
`docs/results/m2b1-probes.md` (+ `-run.txt`), `docs/results/m2b1-sabotage.md` (+ `-run.txt`).

## Context

`driftguard_app` runs every tenant query, and `orgs` / `memberships` / `audit_events` are tenant tables whose RLS asks only
"is this row in the current org". Creating an org has no tenant yet, so the caller sets `app.org_id` to the new id. RLS cannot tell a
new org from an existing one: with `app.org_id = E` for an existing org, a `memberships` insert passes `tenant_isolation`. M1 was safe only
because nobody passes a stolen id; M2 must not rely on that (threat T5).

## Decisions

1. **Three independent layers.** (1) `createOrgWithOwner(userId, { slug, name })` has no id parameter: it generates the UUIDv7 and its input
   schema is strict (`id`, `orgId`, `ownerId` rejected). (2) It inserts `orgs` first, so a colliding id raises `23505` and the whole
   transaction rolls back. (3) A restrictive INSERT policy `first_owner_guard` on `memberships`. N09 showed they fail independently:
   with layer 3 removed, layers 1 and 2 still held (`m2b1-sabotage.md`).
2. **The guard** (`AS RESTRICTIVE FOR INSERT TO driftguard_app`, ANDed with `tenant_isolation`): `role = 'owner'`, `user_id =
app_current_user()`, the row `orgs.id = app_current_org()` has `created_at = now()`, and no `memberships` row of the org exists. In M2 this
   is the only membership insert the app role can perform; M6 amends it for invitation acceptance.
3. **`app.user_id` and `app_current_user()`** (migration 0008) mirror `app.org_id`: transaction-local (`set_config(..., true)`), NULL when unset
   or empty (fail closed), `22P02` on junk. Only `withTenantUser` in `src/tenant/with-tenant.ts` sets it (the one file the lint rule allows
   `set_config` in); today only `createOrgWithOwner` calls it, M2b-2's `withMember` will. N25: the pooled-connection leak tests assert it is
   cleared after commit, rollback, an aborted transaction and under concurrent interleaving. In M2 it is used for one thing, this guard: a
   restriction, not a read path (spec §4.6).
4. **Audit in the same transaction** (I4): `org.created` and `member.added` are inserted with the org and membership; a fault injected after the
   audit insert (immediate and deferred-to-commit) leaves no org, membership or event (N24). `audit_events` is INSERT/SELECT only for the app
   role; details are validated by a strict Zod schema per action (`AUDIT_DETAILS` in core), so no email or content can be stored.
5. **`AUDIT_ACTIONS` lists only what some code emits** (`org.created`, `member.added`), mirrored by `audit_events_action_check`; a parity test
   keeps the CHECK, the TS union and the Zod enum equal, and the integration tests assert every action has been produced. M2c adds its three
   actions with a forward-only migration. _(Correction, M2c-1: M2c adds actions twice, `org.updated`, `project.created`, `project.updated` in
   migration 0011 with slice 2c-1, and the `member.*` actions in a second migration with slice 2c-2; see ADR 0017 items 32-38.)_ Rejected: listing all M2 actions now (the CHECK would admit actions no code emits and N24 would need a
   "pending" list).
6. **`memberships.user_id -> auth_users(id) ON DELETE RESTRICT` is hand-written SQL (migration 0010), not in the Drizzle schema.** Declaring it
   would make `schema/tenancy` import `schema/auth`, which only `src/auth-schema.ts` may do (`public-api.test.ts`). It is the registered
   exemption to M1 convention 2, pinned exactly by `tenant-meta.test.ts` (`TENANT_GLOBAL_FKS`): any other tenant-to-global FK fails. Cost: the
   Drizzle schema alone does not show this FK.

## HTTP door (M2b-2b-3a)

`POST /api/orgs` (`apps/api/src/routes/org-create.ts`) is the only production caller of `createOrgWithOwner`. Evidence:
`docs/results/m2b2-b-3a-*`. Details of the request pipeline are in ADR 0017 items 20-27; what concerns this guard:

7. **Layer 1 now also holds at the HTTP boundary.** The body is a strict schema of `slug` and `name`; `id`, `orgId`, `ownerId` and any other key are
   a 400 `invalid_body` before `createOrgWithOwner` is called. The owner is the authenticated principal, never anything from the request. N08 sends
   each key (alone and together) aimed at an existing org and shows that org gains no member and that nothing is written.
8. **Verified email.** Spec §4.3 lists `org:create` as "scope self, verified email", and the matrix has no field for it. It is implemented as a
   **declaration flag**, `requireVerifiedEmail: true`, on the route (`defineRoute`), checked by the pipeline before the limiter and before the body is
   parsed; an unverified caller gets 403 `email_unverified`. The flag is **outside the permission matrix** (I2: a matrix row is "which org role may
   do this", and `org:create` holds no role). It is used only by `org:create`; a test pins that the set of flagged routes equals exactly
   `{POST /api/orgs}`, that every route with the `org:create` action carries it, and that no org-scoped route does. Rejected: a matrix column (it
   would apply to org roles, which this self-scoped action does not have) and checking it inside the handler (a later self route could forget it).
9. **409 reveals only `slug_taken`.** `mapRepoError` maps a `ConflictError` whose constraint is `orgs_slug_unique` to the code `slug_taken`; any
   other conflict stays `conflict`. The body is exactly `{"error":{"code":"slug_taken","requestId":"..."}}`: no org id, owner, slug, name or
   constraint name, and nothing from `error.message` or the Postgres `detail`. N08 compares the whole response text byte for byte, for a stranger and
   for the slug's own owner, and shows both are indistinguishable. The slug oracle itself is accepted (T10, ADR 0007); it is why the limiter counts
   attempts that fail.
10. **Per-user limit** (5 per rolling hour, key = user id, 429 with `Retry-After`): ADR 0017 items 22-24. A cross-site request and a request the body parser refuses are never charged (ADR 0017 items 28 and 30).

## What was measured (probe U7, PostgreSQL 17)

- `now()` equals `orgs.created_at` inside the creating transaction (also after later statements and `pg_sleep`), and not in the next one.
- **No `42P17`.** The spec marked "an INSERT policy that subqueries its own table" as unconfirmed; PostgreSQL 17 accepts it and the subquery
  sees rows inserted earlier in the same transaction. The "no other membership" conjunct is live: a second owner row for the same user is
  rejected by the policy (`42501`) before the partial unique index could give `23505`. Neither fallback in §3.4 is used; OQ10 (keep the guard)
  is decided: keep, in its full form. My plan's expectation that `42P17` was likely was wrong.

## Rejected alternatives

- **`SECURITY DEFINER create_org()`** (D-M2-8): would remove `INSERT` from the app role entirely, but depends on the owner role's RLS status
  (dev superuser vs CI `BYPASSRLS`) and moves logic into SQL.
- **Repository-only** (no policy): one buggy call from joining a stranger's org.
- **Fallbacks (i) `org_has_no_members()` and (ii) dropping the "no other membership" conjunct**: not needed. (If it ever had to be (ii), the partial
  unique index `(org_id, user_id) WHERE removed_at IS NULL` plus `user_id = app_current_user()` would still stop a second row in the creating
  transaction for any user; this was not tested, because it was not needed.)

## Consequences and limits

- The guard stops **bugs** (a code path adding a member to the wrong org, a later milestone's mistake). The settings are plain GUCs, so a process
  running arbitrary SQL as `driftguard_app` can set them itself and create its own orgs; that is out of scope (spec §2, §3.4 "honest limit").
- Seeding a populated org in tests uses the owner role (`seedMember`, a named harness exception): the app role cannot insert a second member.
- Orgs can still be inserted without memberships through M1's `orgs.create` (fixtures); spec §7's A1 deliberately ignores such orgs.
- Adding non-test files to `packages/core/src` (`AUDIT_ACTIONS`, `ORG_ROLES`, `AUDIT_DETAILS`) changes the live `codeSha256` of the stats
  provenance (`packages/stats/sim/provenance.ts` hashes `packages/core/src`). No test pins a value, but the hashes cited in
  `docs/results/stats-*` no longer equal the live one (M2a-2's `principal.ts` already moved it). The stats evidence was not rerun.
- Known test-infrastructure race, not caused by this slice: `migrations.test.ts` and `fk-index-policy.test.ts` both call `bootstrapAndMigrate()`
  and can overlap on the cluster-wide roles ("tuple concurrently updated" in `ALTER ROLE`; seen once in three full runs, passed on re-run).
