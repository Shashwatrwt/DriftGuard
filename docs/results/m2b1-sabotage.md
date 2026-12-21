# M2b-1 sabotage control for N09 (2026-12-21)

Question: does N09 (`packages/db/test/integration/first-owner-guard.test.ts`) actually depend on the restrictive policy, or would it pass
without it?

Method (one-off, recorded): copy `packages/db/drizzle/0010_m2b1_rls_grants_first_owner_guard.sql` to the scratchpad, wrap the
`CREATE POLICY "first_owner_guard"` statement in a `/* ... */` comment, run the file against a freshly built template database
(`pnpm --filter @driftguard/db exec vitest run --config vitest.integration.config.ts test/integration/first-owner-guard.test.ts
--reporter=verbose`, output in `m2b1-sabotage-run.txt`), restore the file, `diff` the restored file against the copy (empty).

Result: **16 failed, 8 passed** of 24.

- Failed (the policy is the only thing stopping them): every "later transaction" insert (stranger as owner into populated org E, existing
  admin/owner, roles admin/member/viewer); the right user for org F with no memberships; `app.user_id` unset; a row for a user other than
  `app.user_id`; all five conjunct tests in the creating transaction; the follow-up insert after a legitimate creation.
- Passed, as they must without the policy: `INSERT orgs` with E's id (`23505`, primary key: layer 2), a row for another org than
  `app.org_id` (`tenant_isolation`), the forced-collision, slug-conflict and strict-input tests (layers 1 and 2), the U7 `now()` test, the
  positive control.
- The in-suite sabotage test also failed in this run, because the migration no longer contains the policy it re-creates from.

So N09 detects the missing guard, and the three layers fail independently (layers 1 and 2 kept holding with layer 3 removed).
In the normal run (policy present) all 24 pass; the in-suite sabotage control drops the policy in a throwaway database, shows the stranger
becoming an owner of org E (the hole), re-creates the policy from the migration text and shows the same attempt rejected again.
