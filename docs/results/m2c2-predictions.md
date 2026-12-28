# M2c-2 predictions (each block written BEFORE the run it predicts)

## Commit 2, core (member rules, freshness, audit actions)

Red run = the new tests exist, `member-rules.ts` and the new enum entries do not.

- `member-rules.test.ts`: whole file fails at import (module absent). Predicted: 1 failed *file*, 0 of its tests counted as run.
- `audit-details.test.ts`: the existing "five actions" assertion is rewritten to eight; predicted to fail on `expected [ 5 actions ] to deeply equal [ 8 ]`, and the three `member.*` detail tests to fail with `undefined` schema (TypeError `Cannot read properties of undefined (reading 'parse')`).
- All other core tests: pass unchanged. Predicted red total: 2 failed files, the rest of the 10 existing files pass.

Green prediction: 11 files pass; test count = 155 - 1 (rewritten actions test is replaced, not added) + new tests. The oracle tests iterate literal grids, so counts are not predicted per row; non-vacuity assertions (at least one `ok`, `forbidden` and `reauth_required` outcome in each grid) must hold.

Observed core green: 11 files / 334 tests pass (the grids iterate, so the count is much larger than 155; the earlier statement "count not predicted per row" held).

## Commit 3, migration 0012 (member.* audit CHECK)

State after commit 2: core lists 8 actions, `membership.ts` CHECK literal and the database still 5.
- Red: `repo-enum-checks.test.ts` (db integration) fails. Predicted: the audit-action parity assertion fails, listing exactly `member.role_changed`, `member.removed`, `member.left` as in TS but not in the CHECK (message shape `expected [ 5 ] to deeply equal [ 8 ]`). Other db integration files pass, except any file that iterates AUDIT_ACTIONS against the database (`audit-actions-produced.test.ts`, N24, predicted to fail: 3 actions unproduced).
- After editing only the schema literal (no migration): `db:check` predicted to FAIL ("generate produces a diff"), because the literal differs from the 0011 snapshot.
- Green: `db:generate` emits `0012_*.sql` with DROP + ADD of `audit_events_action_check` over 8 actions and a new snapshot; `db:check` passes; `repo-enum-checks` passes. `audit-actions-produced` stays red until commit 5 (nothing emits the actions yet): predicted, and recorded as the known transient.

Observed commit 3: red run = exactly the 2 predicted failures (repo-enum-checks parity listing the 3 new actions; audit-actions-produced). `db:check` before the migration: FAILED as predicted ("generate wanted to create 0012..."). After `drizzle-kit generate` (name `m2c2_member_audit_actions`), `db:check` ok; parity + migrations tests pass; `audit-actions-produced` still red as predicted (transient until commit 5).

## Commit 4, migration 0013 (auth_users co-member read) and the privilege tests

Edits made BEFORE the migration (so they are the red evidence): fixture `driftguard_app.auth_users` gets `selectColumns: [email,id,name]` (and `[]` for the other three, `deferred` dropped); `tables.ts` registers the second policy `auth_users_co_member`; `auth-role-and-privileges.test.ts` rewritten where it encoded "deferred"; new `auth-users-co-member.test.ts`.

Red prediction (db integration; unit privilege test is already consistent):
- `privilege-snapshot-vs-spec` (unit): GREEN already. It now parses the spec cell `SELECT (id, name, email)` and compares it with the fixture; fixture and spec agree.
- `auth-role-and-privileges`: 3 failures: (1) app role "exactly the snapshot privileges" for auth_users (SELECT columns expected [email,id,name], got []); (2) the rewritten "fails closed" test (a SELECT of id with no org set must return 0 rows; before 0013 it is 42501); (3) the two-policy assertion (1 row instead of 2). Everything else in the file passes.
- `tenant-meta`: 1 failure, "every global table has the RLS flags and policy names it declares" (expected 2 policies, found 1).
- `auth-users-co-member` (new): failing = every test that needs the grant or policy (co-member list per org, org-B-only user hidden, removed member hidden, join used by the list, the read for the unset org). PASSING already, and why: the 42501 tests (`SELECT *`, hidden columns, INSERT/UPDATE/DELETE: the app role has no privilege yet, which is the same answer the final grants give), and the Better Auth gate rows (flags forced, auth role sees every user): nothing has changed for them yet. Their value comes from staying green AFTER 0013 and from sabotage S9/S9b.
- Predicted totals for these 3 integration files + 1 unit file: failed tests = 3 + 1 + 6 = 10 (the 6 is my count of the new-file tests that need the grant; recorded as a prediction, the observed count may differ by the number of `it`s I end up writing).

Green prediction: 0013 applied: all of the above pass; whole db integration suite = 640 + new tests, 0 failures except the known transient `audit-actions-produced` (3 actions unproduced) until commit 5.

### Observed (red run, m2c2-red-db-0013.txt + m2c2-red-db-unit-privilege.txt)
- Unit privilege test: 17/17 passed already (as predicted).
- Integration: 11 failed / 62 passed in 3 files: auth-role-and-privileges 3, tenant-meta 1, auth-users-co-member 7 (of 12). Predicted 3+1+6=10: the 6 was a miscount on my side, the new file has 7 tests that need the grant or policy (by-id invisibility counted as its own test). Failing names match the predicted causes; the 42501 and Better Auth gate tests passed already, as predicted.

### Observed (green, after 0013)
- 3 files: 73/73 pass (m2c2-green-db-0013.txt). db:check ok.
- Whole db integration: 652 tests, 651 pass, 1 fail = the known transient audit-actions-produced (640 baseline + 12 new = 652, as predicted).
- auth integration 8 files/20 tests, api integration 20 files/121 tests: equal to baseline (Better Auth flows unaffected by 0013).
- S9 (policy dropped / USING true) sabotage still to run with the other DB-level sabotages.

## Commit 5, members repository (red run, written BEFORE the run)

State of the tree for the red run: errors (LastOwner, ReauthRequired, OrgBusy), `lockOrgForMembershipChange`, the `guard()` 55P03 mapping, the `memberLockTimeoutMs` option and `members` on `MemberRepos` exist; the four `members` methods are a SKELETON that throws `Error('not implemented')`. Tests added/changed: `members-repo.test.ts` (new), `u7-org-lock-probe.test.ts` (new), `with-member.test.ts` (pin rewritten), `member-repos-audit.test.ts` (members classified, 3 probes), `audit-actions-produced.test.ts` (member emitters driven), `unit/member-lock-option.test.ts` (new), `unit/public-api.test.ts` (3 errors added).

Predictions (files: members-repo, u7 probe, with-member, member-repos-audit, audit-actions-produced, unit member-lock-option, unit public-api):
- `member-lock-option` unit: GREEN already (the option and its validation are real): 15 tests.
- `public-api` unit: GREEN already.
- `u7-org-lock-probe`: GREEN already, 5/5. These are probes of existing schema and grants, not red-first tests (stated in the plan); the evidence is the raw output.
- `with-member.test.ts`: GREEN already, including the 4 rewritten pin tests: the skeleton already exposes `members` with exactly four keys, so the new pin passes. Its red evidence is the OLD pin, which fails on the skeleton (`members` matches /member/); its bite is shown by sabotage S12 (expose `members` on the withTenant door).
- `members-repo.test.ts` (199 tests by my count): 198 FAIL ("not implemented" surfaced as an unmapped Error, which the `outcome()` helper rethrows), 1 PASSES: the grid non-vacuity test (it only checks the set `seen`, filled by the failing tests before they fail, and the table size 20). That one is a known weakness of an order-dependent check; recorded, not hidden.
- `member-repos-audit.test.ts`: 3 FAIL (the three new member probes "adds exactly one event"), everything else passes, including the classification-completeness test (members.list read-only, three audited).
- `audit-actions-produced.test.ts`: 1 FAIL (changeRole throws not implemented).
- Predicted total: 202 failed tests in 3 files; all other tests in the 7 files pass.

### Observed (red run, m2c2-red-db-members.txt, m2c2-red-db-unit-members.txt)
- Integration: 3 files failed, 2 passed; 202 failed / 51 passed (253). EXACTLY as predicted (202 failed in members-repo, member-repos-audit, audit-actions-produced).
- Unit: one prediction WRONG: public-api failed, not green. Its pin forbids the substring auth (any case) in index.ts, and the new export ReauthRequiredError contains it. Fixed by renaming the class FreshSessionRequiredError (HTTP code stays reauth_required). member-lock-option unit: 22/22 other tests passed as predicted.

### Observed (green, commit 5)
- members-repo run 1 (m2c2-green-db-members-run1-FAILED-3-tests.txt): 250 passed / 3 FAILED (the three N24 fault tests): test bug, not code. Drizzle wraps the driver error, so the message is Failed query... and the injected fault is in cause; fixed by using the pgError helper as the existing N24 test does.
- run 2 (m2c2-green-db-members-run2.txt): 5 files, 253/253 passed.
- Full db integration: 42 files, 861/861 (m2c2-green-db-integration-commit5.txt); audit-actions-produced is green again (the known transient from commit 3 is closed).
- Full db unit: first run 1 failed (P6a source guard: set_config call with String(...) inside; guard reads args to the first paren). Fixed in source (string built before the call), unit rerun 10 files / 208 passed. The raw failed output was overwritten by my own rerun into the same file; an excerpt is kept as m2c2-green-db-unit-commit5-FAILED-source-guard-EXCERPT.txt and labelled as not raw.
- U7 probe: 5/5 (m2c2-probe-u7-run1.txt, m2c2-probes.md).

## Commit 6, forced-interleaving suite (predictions written BEFORE the runs)

File: `test/integration/member-concurrency.test.ts` (22 tests: model self-check 2, S1 2+1 literal trace, S2 2, S3 2, S4 6, S5 3 sizes x 20 repetitions, S6 1, S7 1, S8 1, supplementary stress 1) with the `Gate` harness (`test/harness/gating-pool.ts`).
- GREEN run (real implementation, lock present): all 22 pass. Wall time: I expect well under 60 s for the file (my guess is 10-25 s; S5 builds 60 orgs and up to 5 one-connection pools each). This is a guess, not a measurement.
- RED run under sabotage S1 (the `FOR NO KEY UPDATE` select removed from `lockOrgForMembershipChange`, everything else unchanged): every forced schedule in which the second party must wait FAILS, each with the soft assertion `schedule <name>: <B> was not blocked by <A>` plus a status or final-state mismatch:
  S1 (2 orders + literal trace) -> 3 failures; S2 -> 2; S3 -> 2; S4 -> 6; S6 -> 1; S8 -> 1 (the rename is not blocked) = 15 failures predicted.
  S5 (3 tests): predicted to FAIL for N >= 2 in at least one repetition (without the lock the recount of a leaving owner can see the other, uncommitted, owner row): not certain per repetition, so the 3 S5 tests are "failing (probable)", i.e. 15-18 failures.
  S7 (stale actor) does NOT depend on the lock for its outcome because A starts after B committed: predicted to PASS under S1 (it is a re-read test, killed by S3/S2, not by S1). Model self-check: passes. Stress test: probably passes (the CAS and the recount hold most of the time without the lock; unlikely to reach a state with zero owners in 200 random ops) - reported as it comes out.

### Observed (commit 6, run 00 = before the assertion-order change; files m2c2-conc-*-run-00-superseded-before-assertion-order.txt)
- GREEN run 00: 22/22 passed in 4.94 s (my guess of 10-25 s was too high: wrong).
- RED run 00 (S1: the FOR NO KEY UPDATE removed): 18 failed / 4 passed, 88.5 s (the 5 s polls for "blocked" dominate). Failing: S1 3, S2 2, S3 2, S4 6, S5 3, S6 1, S8 1 = 18, the top of my 15-18 range. PASSING: the 2 model self-checks, S7 and the stress test (all predicted). Reasons are the intended ones: soft assertion "schedule X: B was not blocked by A" in every forced schedule (trace shows B:NOT-BLOCKED and both parties ok); S5: outcomes=ok,ok (both owners left). Restore proven with cmp (silent).
- Change after run 00: the safety assertion (owners >= 1) is now the first assertion in the ordered schedules and in S5, so a red run names it first. Runs 01 below are with the final test code.

### Observed (commit 6, run 01 = assertion order changed; files m2c2-conc-*-assistant-run-01-superseded-weak-stress.txt)
- GREEN: 22/22, 5.05 s. RED (S1): 19 failed / 3 passed, 88 s. The extra failure vs run 00 is the SUPPLEMENTARY stress test: under S1 it reported {ok:3, forbidden:7, not_found:188, conflict:2}: the compare-and-set caught two writes that the missing lock let through (defence in depth), and the test fails on the conflict assertion. In run 00 the same test passed under S1: it is unstable by nature (can pass by luck), as labelled. The distribution also shows the stress test was nearly empty (188 of 200 operations hit people who had already left), so it is changed: the owner role re-seats actor and target before each operation.
- Naming: my runs are now m2c2-conc-{green,red-s1}-assistant-run-NN.txt, so they cannot collide with the owner 30x series (m2c2-conc-green-run-NN.txt).

Prediction for run 02 (final test code, written before the run): GREEN 22/22 with the stress test seeing more ok outcomes (my guess: between 20 and 100 of 200; the new floor assertion is ok >= 20, which is a guess, not a measurement; if it fails I report the observed number and adjust honestly). RED (S1): 18 or 19 failed (the stress test may or may not fail under S1, it can pass by luck); the 18 forced/controlled tests fail as in run 00.

### Observed (commit 6, FINAL assistant runs 02: m2c2-conc-green-assistant-run-02.txt, m2c2-conc-red-s1-assistant-run-02.txt)
- GREEN: 22/22 in 5.38 s. (Wall time guess was wrong again: faster than predicted.)
- RED (S1 lock removed): 19 failed / 3 passed, 88.4 s. Passed: 2 model self-checks + S7. Failed: S1 3, S2 2, S3 2, S4 6, S5 3, S6 1, S8 1 + the stress test = 19. My prediction (18 or 19) holds. Every forced schedule names the safety property first: "owners >= 1 (safety): ... expected 0 to be greater than or equal to 1" with the trace showing <B>:NOT-BLOCKED; S4 shows it in 3 of the 6 orders (the other 3 failures are the not-blocked assertion and the trace/status mismatch, with at least one owner left by luck of that order); S5 rep 0 of every size: outcomes all ok, 0 owners. Stress under S1: {ok:53, forbidden:78, not_found:52, conflict:17}: 17 compare-and-set conflicts that the lock normally prevents; the stress test fails on the conflict assertion. It is supplementary and was unstable between runs (passed under S1 in run 00), so it proves nothing by itself.
- S7 passes under S1 as predicted: it is killed by S2/S3, not by S1.
- Restores proven with cmp (silent) after every red run; patch docs/results/m2c2-s1-lock-removed.patch checked with git apply --check (applies cleanly to the current tree, NOT applied).
- Owner 30x loop command: unchanged from plan section 17 (vitest invocation re-checked against packages/db/package.json test:integration script: vitest run --config vitest.integration.config.ts).

## Commit 7, db:audit rule A1 and N22 (predictions written BEFORE the run)

Tests: `unit/audit-registry.test.ts` (A1 added to the three registry expectations), `integration/audit-a1-active-owner.test.ts` (new, 4 tests).
Red (A1 absent from `AUDIT_RULES`): registry unit: 2 failures (the id list; the SQL-rule list), the table-list test passes. New file: 3 failures (registry test; the tamper test, which finds nothing; the SP5 guard at drop: `allowAuditViolations` was declared but db:audit found nothing to allow, reported as an afterAll/teardown error); the clean-database test PASSES vacuously (nothing reports anything yet), as does the read-only test. So 3 failed + 2 passed in that file, plus the SP5 teardown error.
Green: all pass. Full db integration after A1: I predict that A1 may trip the SP5 guard in some EXISTING test file that leaves an org with memberships and no active owner (candidates: with-member.test.ts, the auth/org-creation tests that remove or demote the owner by the owner role). If so the test is fixed (not A1 weakened) and the list is recorded below. I do not know how many; my guess is 0-3 files.

## DB-level sabotage runs (predictions written BEFORE any of them; counts are failing TESTS, names in brackets)

Procedure per sabotage: the files to change are copied to the scratchpad, ONE edit set is applied (the script refuses an edit that does not match exactly once), the named test files run (raw output in `docs/results/m2c2-sabotage-<name>.txt`, failed or wrong-reason runs kept), the files are copied back and compared byte for byte (the line "RESTORE CHECK ... byte-identical" is in each raw file). Core mutants rebuild core `dist` before the db run and again after the restore. Run driver: a script kept outside the repo (scratchpad), one invocation per sabotage.

Clean baseline first (CLEAN): members-repo (now 199 + 3 future-session rows + the existing = all), concurrency, audit files, pin, A1, privilege files, core member-rules: predicted ALL PASS.

| # | Mutation | Predicted failures |
|---|---|---|
| S1 | lock select removed (repo level) | members-repo: 3 statement-order tests + lock-timeout test + lock-leak test (org_busy part) + S20 timing test = 6. Concurrency: 18 or 19 as before (the 88 s file). |
| S2 | lock + actor re-read only when the pre-lock target is an owner | members-repo: 3 statement-order + F2 stale-actor test + lock-timeout + S20 timing = 6. Concurrency: S6, S7, S8 = 3 FAIL; every `owners >= 1` assertion SURVIVES (S1-S5 forced schedules all touch owners and lock). So S2 is killed, but not on the last-owner safety property. |
| S3 | actor role taken from the door, no re-read | members-repo: F2 stale-actor test = 1. Concurrency: S7 = 1. |
| S4 | recount result ignored | members-repo: N05 3 tests. Concurrency: S1 x3 + S5 x3 = 6. A1 file: 1 (the refused sole-owner leave is not refused). |
| S5 | R2 removed (both rules) | core unit: 12. members-repo: 13 (10 role-change rows + 2 removal rows + the F2 "target promoted to admin" test). Concurrency: S7 = 1 (the admin removal is no longer refused). |
| S6 | R3 not applied to the NEW role | EQUIVALENT MUTANT predicted: every row passes, core and DB (an admin is refused by R2 before R3 is reached; non-admin non-owners are refused earlier). Reported as survived if so. |
| S7 | R4 not applied to revoking an owner | core unit: 4 (owner changes owner to admin/member/viewer with a stale session; owner removes owner stale). members-repo: 4 (same rows). |
| S8 | R0 removed | core unit: 2 (self role change grid; self removal). members-repo: 2 (R0 test of the owner role; N05 sole owner self-demote, which then meets the recount: 409 instead of 403). Admin self-rows survive R0 removal because R2 refuses them anyway. |
| S9a | co-member policy statement dropped, grant kept | co-member file 7, privileges file 1 (two-policy assertion), tenant-meta 1, members-repo list x4 = 13. The "fails closed" privileges test PASSES (no policy also means 0 rows). |
| S9b | policy replaced by USING (true) | co-member 6 (not the join test), privileges 2 (policy text; fail-closed) = 8; members-repo list passes (the join with memberships limits it). |
| S10 | list selects email for every role | members-repo: list as member, list as viewer, recorder = 3. |
| S11 | remove writes no audit row | members-repo 14 (11 allowed grid rows, audit-details test, fault test control, statement-order remove), member-repos-audit 1, audit-actions-produced 1, concurrency S3 x2 = 18. |
| S12 | `members` exposed on the withTenant door | with-member.test.ts: 1 (runtime key/method-name test on the withTenant door). The recorder-behaviour test passes (the fake method issues no statement). |
| S14 | lock_timeout never set | members-repo: 3 statement-order + lock-timeout + lock-leak = 5 (the last two fail by the named 5 s cap, "expected OrgBusyError"). |
| S15 | A1 ignores removed_at | A1 file: 1 (the N22 tamper test). |
| S16 | no-op change writes an audit event | members-repo: 13 (11 no-op grid rows + 2 no-op tests). WRONG REASON relative to the plan text: the event is refused by the strict details schema (`from !== to`), so the call throws a ZodError instead of the audit delta being 1. Reported as such. |
| S18 | CAS role predicate removed | members-repo: 1 (the statement-text test "the update is a compare-and-set"). Concurrency: 0 failures (S6 and S7 survive because the lock covers them): a SURVIVOR for the forced schedules, killed only by a weak statement-text assertion. |
| S19 | future-dated session tolerance removed (any future date is fresh) | core unit: 2-3 rows; members-repo: 2 (120 s and 1 h in the future). |
| S20 | freshness read with now() (transaction start) | members-repo: S20 timing test + 3 statement-order tests (they require clock_timestamp()) = 4. |
| S2+S18 | double change, NOT a standard sabotage, shows the S6 schedule CAN reach zero owners | concurrency: S6 fails on "owners >= 1 (safety) ... expected 0". The other schedules touch owners and lock, so they pass; S7/S8 fail as in S2. |

## Follow-up experiment after the S2 / S2+S18 results (prediction written BEFORE the runs)

Finding so far (S2 and the double, raw files m2c2-sabotage-s2-conditional-lock.txt and ...s2-plus-s18-double-NONSTANDARD.txt): S6 did NOT fail under S2 and did NOT fail under S2+S18. My S2 mutant skips the lock but still re-reads the target AFTER that point, so it judges the CURRENT target (an owner) and refuses (R2); and S6 parks the actor right after the door read, before any later read. So the S6 schedule as built does not exercise the situation of plan finding F1 (rules applied to a target row read BEFORE the lock). That is a limit of my S6 schedule and of my S2 mutant, found by running them, and it is reported as such.

Experiment to settle F1 properly: a FAITHFUL S2 mutant (S2f): the target is read once, before any lock, the lock and the actor re-read happen only when that target is an owner, and the rules, the update and the recount use THAT pre-lock row. Plus an env-gated schedule variant S6m (skipped unless M2C2_MUTANT_SCHEDULE=1; under the real implementation it would deadlock the test, because parking after the second membership read parks the transaction while it holds the lock) that parks the actor after the pre-lock target read.
Predictions:
- S2f alone (with CAS): S6m FAILS on the trace/status (A is not blocked; its CAS finds role <> 'member', so it ends in `conflict`, not `forbidden`) but its safety assertion `owners >= 1` HOLDS (owner M remains). S7 and S8 fail as in S2. So the CAS alone keeps the owner count safe even without the lock for non-owner targets (this is the claim of A26).
- S2f + S18 (no CAS): S6m FAILS ON THE SAFETY ASSERTION: `owners >= 1 (safety) ... expected 0` (A removes the new owner M while O1's leave is still uncommitted; A's recount still sees O1; both commit). This proves the S6 schedule can reach zero owners and that the lock for owner targets and the CAS are each necessary there.
- Standard S6 (park after the first read) still passes under both mutants (it cannot see them); S6m is the discriminating schedule.

## Observed: DB-level sabotage runs (raw files docs/results/m2c2-sabotage-*.txt; every one ends with "RESTORE CHECK ... byte-identical"; the script also printed "identical" for each)

Clean baseline before the sabotages (m2c2-sabotage-clean-baseline-before-sabotage.txt): core member-rules 176/176, db 9 files 350/350.

| # | Predicted | Observed | Verdict |
|---|---|---|---|
| S1 | members-repo 6; concurrency 18-19 | members-repo 6 (3 statement-order, lock-timeout, lock-leak, S20 timing) + concurrency 19 = 25 failed | as predicted |
| S2 | members-repo 6; concurrency S6, S7, S8; all `owners >= 1` survive | members-repo 6 as predicted; concurrency 3 failed but NOT the predicted three: S7, S8 and the stress test; **S6 PASSED** (wrong prediction, see follow-up); every safety assertion survived | partly wrong. Killed, but not by S6 |
| S3 | members-repo 1; concurrency S7 | members-repo 1 (F2) + concurrency 10: S7, S2 x2, S4 x6 and the stress test = 11 | killed, more widely than predicted (a stale actor with the door's owner role also breaks the cross-demote and cycle schedules, which I had not thought of) |
| S4 | members-repo 3; concurrency 6; A1 file 1 | members-repo 4 (N05 x3 + lock-leak test, whose last_owner part fails), concurrency 6 (S1 x3 + S5 x3), A1 file 2 (the clean-state test and the N22 test that depends on it), plus TWO FILE-LEVEL failures at teardown: the SP5 guard (db:audit rule A1) found ownerless orgs in members-repo and member-concurrency | killed; A1 + SP5 detected the damaged data on their own, an unplanned confirmation of the backstop |
| S5 | core 12; members-repo 13; concurrency 1 | core 12; members-repo 14 (I missed the "denied no-op stays denied" test); concurrency 1 (S7) | core exact; db off by one (my count) |
| S6 | equivalent mutant, all pass | all pass: core 176/176, members-repo 202/202 | as predicted: EQUIVALENT (R3's new-role clause is shadowed by R2 for admins and by the earlier refusal for member/viewer actors). Survivor, not a test gap |
| S7 | core 4; members-repo 4 | core 4; members-repo 4 (the same 4 rows each) | exact |
| S8 | core 2; members-repo 2 | core 2; members-repo 2 | exact |
| S9a | co-member 7, privileges 1, tenant-meta 1, list x4 = 13 | FIRST ATTEMPT WRONG REASON (my edit left a half-commented multi-line statement: SQL syntax error in global setup, "no tests"; kept as ...-WRONG-REASON-sql-syntax-error.txt). Second attempt, valid edit: 10 failed: co-member 4 (A, B, removal, join), privileges 1, tenant-meta 1, members-repo list x4 | over-predicted by 3: the by-id, removed-member and no-tenant tests PASS without any policy (no policy means no rows, which is "invisible"), so they are not killed by S9a; S9b kills them |
| S9b | co-member 6 + privileges 2 = 8 | 9 failed: co-member 7 (the join-equals-policy test also fails) + privileges 2 | off by one (my count) |
| S10 | 3 | 3 | exact |
| S11 | 18 | 18 (members-repo 14, member-repos-audit 1, audit-actions-produced 1, concurrency S3 x2) | exact |
| S12 | 1 | FIRST ATTEMPT INFRA FAILURE (Testcontainers "Failed to connect to Reaper", no tests ran; kept as ...-INFRA-FAILURE-testcontainers-reaper.txt). Rerun: 1 failed, 28 passed | as predicted |
| S14 | 5 | 5 (3 statement-order, lock-timeout 5023 ms, lock-leak 5030 ms: both by the 5 s cap) | exact |
| S15 | 1 | 1 | exact |
| S16 | 13, wrong reason | 13, all `ZodError` (the strict details refine from !== to refuses the event), not "audit delta 1": **wrong reason relative to the plan text, as predicted** | as predicted. Note: the intended assertion (audit count unchanged by a no-op) never gets to fire in this mutant |
| S18 | members-repo 1; concurrency 0 | members-repo 1 (statement-text test); concurrency 0 failures | exact. SURVIVOR for every forced schedule: the lock covers S6/S7; only a statement-text assertion kills it |
| S19 | core 2-3; members-repo 2 | core 3 (60.001 s, 1 h, the options row); members-repo 2 | as predicted |
| S20 | 4 | 4 (3 statement-order + the 1.2 s timing test, 1221 ms) | exact |
| S2+S18 (first design) | S6 fails on `owners >= 1` | concurrency 3 failed: S7, S8, stress. **S6 PASSED**, no zero-owner state anywhere | prediction WRONG: my S2 mutant re-reads the target after skipping the lock, so it never acts on a stale one, and S6 parks before that read |
| S2f (faithful) + S6m | S6m fails on trace/status, safety holds; S7, S8 fail | 4 failed: S6m (trace `A:read > P:ok > Q:holds-lock > A:NOT-BLOCKED > Q:ok > A:conflict`, the CAS refused A; NO safety failure), S7, S8, stress | exact. The CAS alone keeps the owner count safe without the lock for non-owner targets (A26) |
| S2f + S18 + S6m | S6m fails on safety | 4 failed; S6m: `owners >= 1 (safety): trace: A:read > P:ok > Q:holds-lock > A:NOT-BLOCKED > Q:ok > A:ok: expected 0 to be greater than or equal to 1` | exact. The S6 schedule CAN reach zero owners; the lock (for owner targets) and the CAS are each necessary in that situation |

Takeaways for the report: (1) the standard S6 schedule cannot see a conditional-lock design (S2) because of where it parks; S6m can, and shows S2 is safe for the owner count only because of the CAS. (2) S18 (no CAS) survives every forced schedule of the real code: only a statement-text test kills it. (3) S6 (R3 new role) is an equivalent mutant. (4) Two runs were invalid and are kept: S9a (my SQL edit), S12 (Testcontainers Reaper).

## Post-sabotage clean verification: predictions (written before the runs)

- core unit: all pass, 155 baseline + new member-rules/audit-details tests (expect about 176 in member-rules plus the rest; exact count recorded).
- db unit: 10 files, 208 tests pass.
- db integration: 44 files; 887 tests + 3 future-session rows, S6m skipped; all pass (known transient flake possible, recorded if it happens).
- db:check: ok. auth integration 8 files / 20 tests. api integration 20 files / 121 tests (equal to baseline).
- lint, typecheck, build with concurrency 1: pass. format:check: fails only on PROJECT_PLAN.md unless my new files need formatting (unknown; prediction: some of my new files need prettier).

### Observed (post-sabotage verification)

| Check | Predicted | Observed |
|---|---|---|
| core unit | pass | 11 files, 334 tests pass (verify and verify2) |
| db unit | 10 files, 208 | 10 files, 208 pass |
| db integration | 44 files, 887 + 3, S6m skipped | 44 files, 890 pass + 1 skipped (S6m), both runs |
| db:check | ok | ok (also after prettier on the meta files) |
| auth integration | 8 files / 20 | 8 / 20 |
| api integration | 20 files / 121 | 20 / 121 |
| api unit | 427 | 427 |
| lint | pass | WRONG: run 1 failed (core: unused type Code in member-rules.test.ts), run 2 failed (db: 19 errors, 12 auto-fixable, in database.ts, with-tenant.ts and four new test files); fixed; run 3 pass. Raw failures kept as m2c2-verify-lint-FAILED-*.txt |
| typecheck, build | pass | pass |
| format:check | some of my new files need prettier | CORRECT: run 1 flagged 15 of my files (incl. generated drizzle meta 0012/0013 and journal) plus PROJECT_PLAN.md; after prettier --write on my files only PROJECT_PLAN.md remains (known) |

Lint errors were fixed without changing behaviour: toString() instead of template literals for numbers, an object property for the polling flag, typed rows, Promise.resolve fallback, startsWith/includes. database.ts keeps null/NaN/string rejected: the option is read as unknown so ?? cannot turn null into the default. After the fixes all suites were rerun (verify2 files): same counts.
