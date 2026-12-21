# M2b-1 probe U7 (2026-12-21)

Spec: `docs/M2_SPEC.md` §0 (U7), §3.4, N09. Raw output: `m2b1-probes-run.txt` (command: `pnpm --filter @driftguard/db exec vitest run
--config vitest.integration.config.ts test/integration/u7-first-owner-guard.probe.test.ts --reporter=verbose`, PostgreSQL 17
from Testcontainers `postgres:17-alpine`). The raw output was recorded BEFORE migration 0010 existed, with the candidate guard
created by the owner role inside the probe. The probe file was deleted afterwards: once the `memberships.user_id` foreign key
(0010) exists it can no longer use random user ids, and it is superseded by `first-owner-guard.test.ts` (N09, the four-way
conjunct matrix, and the U7 `now()` test), which run against the shipped policy. Scope: the `now()` half of U7 and the §3.4 recursion question. The `FOR NO KEY UPDATE` half of U7 is M2c.

## P-now: `now()` equals `orgs.created_at` inside one transaction

As `driftguard_app`: `INSERT orgs` (default `created_at`), then in the same transaction `created_at = now()` was **true** right after
the insert, after `pg_sleep(0.3)` (while `clock_timestamp()` had moved by 0.3 s) and after a further INSERT. In the next transaction
on the same org it was **false**. Confirmed: the guard's "org created in this transaction" condition holds for the creating
transaction and fails for every later one.

## P-recursion: restrictive INSERT policy on `memberships` that subqueries `memberships`

Candidate (created by the owner role in the probe's own database):
`AS RESTRICTIVE FOR INSERT TO driftguard_app WITH CHECK (role = 'owner' AND user_id = app_current_user() AND EXISTS (orgs row = app_current_org() with created_at = now()) AND NOT EXISTS (memberships row of app_current_org()))`.

Observed on PostgreSQL 17: **no `42P17`**. The first-owner insert succeeded; non-owner role, a different user, a second row for a
different user and a second row for the **same** user in the creating transaction were each rejected with `42501` "new row
violates row-level security policy ... for table memberships". The same-user case matters: the partial unique index
`(org_id, user_id) WHERE removed_at IS NULL` would give `23505` if the "no other membership" conjunct were dead; the policy
fires first, so the conjunct is live and sees the row inserted earlier in the same transaction.

Consequence: the spec's primary form (§3.4 layer 3) ships; neither fallback is used. The expectation written in the M2b-1 plan
("PostgreSQL likely raises 42P17, so fallback (i)") was wrong. This confirms the spec's "not confirmed" status resolves in its
favour; nothing in the spec contradicts the evidence.
