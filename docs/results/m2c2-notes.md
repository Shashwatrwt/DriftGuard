# M2c-2 notes: member management and the last-owner lock (DB layer, commits 1-7)

Branch `feat/m2c2-member-management` from `2efb26b`. Every number below comes from a run recorded in `docs/results/m2c2-*`; predictions were written before each run
(`m2c2-predictions.md`, wrong ones included). `docs/M2_SPEC.md`, `CLAUDE.md` and `PROJECT_PLAN.md` were not edited: proposed spec amendments are here (A26 onward; A16-A25
belong to M2c-1) and in ADR 0017 items 39-50. Scope of this session: the DB layer. The four routes, `mapRepoError` cases and the generated HTTP suites are **M2c-3**.

## 1. Before and after (test counts)

| Suite | Baseline (`m2c2-baseline-*`) | After (`m2c2-verify2-*`) |
|---|---|---|
| core unit | 155 | 11 files / 334 (member rules 176, audit details +3, rest unchanged) |
| db unit | 192 | 10 files / 208 |
| db integration | 640 | 44 files / 890 passed + 1 skipped (S6m, env-gated) |
| api unit | 427 | 427 (`m2c2-verify-api-unit.txt`) |
| api integration | 121 | 20 files / 121 (equal) |
| auth unit / integration | 25 / 20 | 25 / 20 (equal; unit: `m2c2-verify-auth-unit.txt`) |

Gates: `format:check` fails only on `PROJECT_PLAN.md` (known, `m2c2-verify-format-check-run2.txt`; run 1 flagged 15 of my files, formatted with prettier);
`lint`, `typecheck`, `build` pass with `--concurrency=1` (lint failed twice first: `m2c2-verify-lint-FAILED-*.txt`, kept); `db:check` passes (`m2c2-verify2-db-check.txt`).
`db:audit` (CLI) was **not run**: `DATABASE_MIGRATE_URL` is not in my shell and `.env` must not be opened (`m2c2-baseline-db-audit-NOT-RUN-no-env.txt`). Rule A1 is exercised
through `runAudit` in integration tests and by the SP5 guard after every integration file (it tripped on no existing file). Privilege diffstat (reviewed, not empty): `m2c2-privilege-diffstat.txt`.

## 2. What was built

Core: `member-rules.ts` (`checkRoleChange`, `checkRemoval`, `isFreshSession`, constants), 8 audit actions with strict details, `EMAIL_VISIBLE_ROLES`.
DB: migration 0012 (CHECK to 8 actions), migration 0013 (`auth_users` column grant + co-member policy), `members` repository on the `withMember` door
(`list`, `changeRole`, `remove`, `leave`), `lockOrgForMembershipChange`, three errors, door option `memberLockTimeoutMs`, `db:audit` rule A1.
Tests: members repo (grid by hand), forced-interleaving concurrency suite (S1-S8 + stress), U7 lock probe, `auth_users` leakage suite, A1/N22, rewritten `withMember` pin.

## 3. Findings (things the plan or I got wrong, found by running)

1. **Spec §4.4 "lock when the change touches an owner" is decided from a stale read.** With a compare-and-set it still keeps the owner count safe (run S2f), so the unconditional lock
   is defence in depth and simplicity, not a safety requirement (A26). Without the CAS the S6 schedule reaches zero owners (S2f+S18+S6m).
2. **My S6 schedule could not see a conditional-lock design.** It parked the actor before the pre-lock target read, and my first S2 mutant re-read the target after skipping the lock.
   Both were limits of my test and mutant, found only because S2 and S2+S18 both passed S6. The faithful mutant S2f and the env-gated schedule S6m answer it.
3. **S18 (CAS removed) survives every forced schedule** of the real code, because the lock covers them. Only a statement-text test kills it, which is weak (it asserts SQL text, not behaviour).
4. **S6 (R3 on the new role only) is an equivalent mutant**: R2 and the earlier refusals shadow it.
5. **S16 fails for the wrong reason**: the strict audit details refuse `from === to`, so the mutant dies on a `ZodError`, never on the intended "audit count unchanged".
6. `ReauthRequiredError` could not be exported: the public-API pin forbids "auth" in `index.ts`. The class is `FreshSessionRequiredError`; the HTTP code stays `reauth_required`.
7. The P6a source guard forbids any call inside `set_config(...)` arguments in `with-tenant.ts`; the timeout string is built first.
8. After the sabotage runs a lint pass found 19 errors in my own new code (all fixed, behaviour unchanged; table in `m2c2-predictions.md`). A prediction of mine ("lint passes") was wrong.
9. Two runs were invalid and are kept labelled: S9a (my edit broke the SQL; rerun valid), S12 (Testcontainers Reaper infrastructure failure; rerun valid).

## 4. DB-level sabotage summary (full predicted-vs-observed table: `m2c2-predictions.md`)

S1 lock removed: 25 failed (members repo 6, concurrency 19); red run `m2c2-conc-red-s1-assistant-run-02.txt` shows `owners >= 1 (safety) ... expected 0` and `B:NOT-BLOCKED`.
Killed: S1, S3, S4, S5, S7, S8, S9a, S9b, S10, S11, S12, S14, S15, S19, S20, S2 (by S7/S8/stress, not S6). **Survivors:** S6 (equivalent), S18 for all forced schedules (killed by one
statement-text test only). **Wrong reason:** S16. **Invalid, rerun:** S9a first attempt, S12 first attempt. Non-standard doubles (S2+S18, S2f+S18+S6m) are not counted in the tally.
Not run here (M2c-3): S13, S17, and the HTTP rows of S5-S8, S10, S11.
Series of 30 green and 30 red runs are **the owner's** (commands in the final report); I ran the file once green (22/22 in 5.38 s) and once red.

## 5. Not established

- **Multi-process behaviour.** All concurrency is several connections of one Node process to one Postgres. The lock is a database lock, so it should hold across processes; that is argued, not tested.
- **`lock_timeout` default 3000 ms** is a design parameter, not measured under load. Only 15 s and 400 ms are exercised. No retry in the API and no `Retry-After` header.
- **Freshness** (15 min window, 60 s future skew) are design parameters; a Better Auth `created_at` written by another process or clock skew between API and DB is not modelled.
  The repository cannot verify the session; it trusts the date the route passes.
- **A1 is detective.** A writer outside the repository (owner role, future code) can still leave an ownerless org; only `db:audit` finds it, after the fact. A trigger that takes the
  same lock is the DB-enforced option and was not built.
- **Email projection is API-level.** The column grant allows `email` to every role; the statement shape stops it. Only the recorder test covers it at DB level; HTTP shape and log tests are M2c-3.
- **Migration 0012 and 0013 ran on fresh Testcontainers databases only**; no existing database was migrated. 0012 takes ACCESS EXCLUSIVE on `audit_events` and scans it.
- **A removed member's sessions stay valid** (they lose the org, not the login); no session revocation until M6.
- **Pending invitations** do not exist yet; the future accept path adds only, but must take the same lock if it can ever change a role.
- **Org rename contends with member mutations** (same row lock); measured only as "blocks".
- **Member list** is unbounded and unpaginated (like A25); no large-org measurement.
- **The concurrency suite uses a hand-written serial model**, written by me from the rules; a shared misunderstanding between model and code would not be caught.
- **Stress test** (200 random ops, 8 workers) is supplementary and can pass by luck; it is not part of the proof.
- **Timing tests** (S20 1.2 s holder, lock timeout 400 ms) are timing-based by construction; they passed on this machine only.
- **No browser, no HTTP-level evidence in this session.** `GET /members` shape per role, N04 over HTTP, N06 over HTTP (supplementary), N07, E1 are all M2c-3.

## 6. Proposed spec amendments (not applied)

- **A26** §4.4: the org lock is taken unconditionally and first by every member mutation; actor and target are read after it. Reason: simplicity plus defence in depth (re-verified authority); the owner count itself is protected by lock-for-owner-targets and the CAS together.
- **A27** OQ6/§4.6: owner and admin see co-member emails; member and viewer see names only (the statement does not select `email`). Constant `EMAIL_VISIBLE_ROLES`.
- **A28** §4.3/§4.4: re-authentication (fresh session) is also required to **revoke** an owner (demote an owner, remove an owner), not only to grant owner. Leave is not gated.
- **A29** §4.3 member routes: `GET /members`, `PATCH /members/:userId {role}` (200 `{member:{userId,role}, changed}`), `DELETE /members/:userId` (body `{}`), `POST /leave` (body `{}`); target is `:userId`, not the membership id.
  Remove-self through the remove route is 403 `forbidden` (use leave). Unknown, removed, non-UUID or foreign target: the same 404. (Built in M2c-3.)
- **A30** §5/§9: the migration split is 0012 (audit CHECK) and 0013 (`auth_users` grant and policy), separate so the privilege change is reviewed alone.
- **A31** U7: the lock half is closed (probe 5/5: lock allowed under FORCE RLS with `UPDATE (name)` only, inside RLS, blocks per `pg_blocking_pids`, no cross-org blocking); `lock_timeout` yields 503 `org_busy`.
- **A32** N06: the loser's status depends on the schedule (cross-demote 403, cross-remove 404, leave x leave 409), asserted per schedule from a serial model, not "fails".
- **A33** §4.3: a role change to the current role is 200 `changed:false`, no write, no audit; authorisation rules run first (an unauthorised no-op is still 403).
- **A34** §7 A1: an org whose only owner is soft-removed is reported; an org with no membership rows is not.
- **A35** CLAUDE.md idempotency (deviation, approved): no idempotency keys on member routes. PATCH to the same role is naturally idempotent; a retried DELETE or leave answers 404.
- **A36** §4.4 freshness: fail closed; window 15 min, 60 s future-skew tolerance, judged with the database clock after the lock; an invalid or further-future date is stale.
- **A37** §4.2: the lock timeout is a door option `memberLockTimeoutMs` (default 3000 ms, integer 1..60 000, else `TypeError`).

## 7. Handed to M2c-3 (found, not built)

- **Routes** in `apps/api/src/routes/members.ts` per A29, all `scope: 'org'`, picked up by N10/N11/N12/CSRF/strictness tripwire; actions `member:read`, `member:role_change`, `member:remove`, `member:leave`; handlers pass `call.principal.sessionCreatedAt` to `changeRole` and `remove`.
- **`mapRepoError`**: `last_owner` 409, `reauth_required` 403 (from `FreshSessionRequiredError`), `org_busy` 503, `conflict` 409 (the CAS), existing `forbidden` for R0-R3.
- **Generated suites**: new `FixtureKind` `'member'` and a provisioning step that creates disposable targets and actors before N03's `before` snapshot; update ledger extended to `memberships`; hand-edited lists in `n17-path-only-org.test.ts` and `path-variants.test.ts` (3 to 6 write routes) and the "4 successes" style counts in N03; `own` cases stay GET-only.
- **HTTP tests**: N01 (4 routes), N03 (audit +16: role_changed 4, removed 4, left 8, predicted in the M2c-2 plan, not yet run), N04 escalation table (>= 24 rows, sessions aged by an owner-role UPDATE of `auth_sessions.created_at`), N05, N06 supplementary (20x), N07 (including: a removed member can sign in and `GET /api/me`), N17 body variants, `GET /members` shape per role and "email appears in no log line", E1.
- **Sabotage**: S13 (`mapRepoError` omits `last_owner`), S17 (PATCH handler passes `new Date()`), HTTP rows of S5-S8, S10, S11.
- **Gate for 0013**: E1 and N07 over the real Better Auth flow (this session ran the existing auth and api integration suites: equal counts).
- **DELETE with a JSON body**: the CSRF guard requires `Content-Type: application/json`, so `DELETE` carries `{}`; some proxies, clients and gateways drop or reject bodies on DELETE. No such client was tried.
- **Cleanup**: `orgs.create` is still exposed on the `withMember` door (should go); harness `seedMemberByUrl`/`setRoleByUrl` exceptions can partly be retired now that a members repository exists.
- **Open**: OQ13 and the lock-timeout default (measure under load), a trigger as hardening, statement-text test for the CAS (S18) is weak, per-file timing of the concurrency suite on slower CI.
