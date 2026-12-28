# M2c-3 predictions (written BEFORE each run; observed values are appended in a later section, wrong ones included)

## 1. Baselines (before any edit)

Prediction: every count equals the M2c-2 final counts. A different count means a flake or drift, so the run is repeated and both runs are kept.

| Suite | Predicted |
|---|---|
| api unit | 427 passed |
| api integration | 121 passed, 20 files |
| core unit | 334 passed, 11 files |
| db unit | 208 passed, 10 files |
| db integration | 890 passed + 1 skipped, 44 files |
| auth unit / integration | 25 / 20 passed |

Wall times of the generated suites (N01, N03, N17, path-variants, csrf-generated, E1) are read from the per-file durations of the api integration run. No prediction of the values; they are the reference for the later comparison.

### 1.1 Observed (baselines, all taken on the unmodified tree of branch feat/m2c3-member-routes)

| Suite | Observed | Evidence | Prediction |
|---|---|---|---|
| api unit | 427 passed, 22 files | `m2c3-baseline-api-unit.txt` | right |
| api integration | 121 passed, 20 files, 40.17 s (second, verbose run: 35.44 s) | `m2c3-baseline-api-integration.txt`, `m2c3-baseline-api-integration-per-file.txt` | right |
| core unit | 334 passed, 11 files | `m2c3-baseline-core-unit.txt` | right |
| db unit | 208 passed, 10 files | `m2c3-baseline-db-unit.txt` | right |
| db integration | 890 passed + 1 skipped, 44 files, 30.51 s | `m2c3-baseline-db-integration.txt` | right |
| auth unit / integration | 25 passed (5 files) / 20 passed (8 files) | `m2c3-baseline-auth-unit.txt`, `m2c3-baseline-auth-integration.txt` | right |

Mistake of mine, kept: the first core run used `pnpm --filter @driftguard/core test`, but the package has only `test:unit`; pnpm ran nothing and the output file was empty. It is kept as `m2c3-baseline-core-unit-FAILED-empty-wrong-script-name.txt` (the same slip happened in M2c-2). The rerun with `test:unit` is the baseline.

Per-file wall times: the vitest `verbose` reporter prints per-TEST durations, not per-file, and the `openActors` hook time was not captured (no PROBE_LOG). Per-test figures in the verbose file: N03 oracle tests 106 + 317 + 37 ms, N01 cases 131-309 ms, N17 up to 1122 ms, E1 353 ms, csrf-generated up to 644 ms. The hook cost of the new provisioning is therefore compared by whole-file duration in later runs, not by a baseline hook time. That is a limit of the baseline.

## 2. Red run (skeleton: handlers return 501, `mapRepoError` untouched), predicted BEFORE the run

State of the tree: all tests of the slice are written, the four member routes are registered with their FINAL declarations and a handler that returns a 501 RouteResult, `VALID_REQUESTS` entries/`provision` and the harness helpers exist. `pnpm --filter @driftguard/api typecheck` and `lint` pass before this run (so a red test is red for a behavioural reason, not a compile error).

**Correction to my own plan (section 4 of the plan file) made before the run.** The plan said self-demote/remove and admin-on-owner 403s are "green already". They are not: those refusals are rules R0-R3 inside the repository, which the skeleton never calls. Only a role WITHOUT the action (member, viewer) is refused by `can()` before `run`. Likewise the plan listed U8 (`route-cases.test.ts`) as red; the `VALID_REQUESTS` entries were written together with the tests, so it is green at the skeleton.

### 2.1 api unit (25 files expected: 22 baseline + errors, members-route, fixture-consumption-guard)

| File | Prediction |
|---|---|
| `errors.test.ts` | RED: exactly the 3 new rows (`LastOwnerError` -> 409, `FreshSessionRequiredError` -> 403, `OrgBusyError` -> 503). The regression pins and the key-set test GREEN |
| `members-route.test.ts` | RED: the handler groups (path userId and `sessionCreatedAt` passed through, exact answer key sets, error classes mapped). GREEN: the declaration table and the strict-body refusals (the parse precedes `run`) |
| every other unit file, `route-cases`, `body-strictness`, `fixture-consumption-guard`, `n10`, `csrf-generated` | GREEN |

So: 2 failing files, 23 green. Test counts are recorded, not predicted (several tests are `it.each`).

### 2.2 api integration (28 files expected: 20 baseline + session-aging, members-list-http, n04, n05, n06, n07, member-error-codes-http, shared-actor-integrity)

RED (12 files): `n01-cross-tenant` (own GET members 200 and the mixed-id test), `n03-matrix-http` (every allowed cell of the 4 routes, "exactly the declared writes", success counts; denied 403 for member/viewer and invalid-body 400 stay GREEN), `n17-path-only-org` (valid-write variants of the member routes; vacuity list and injections GREEN), `path-variants` (the own GET members variant; invalid-body writes GREEN), `members-list-http` (M1-M4, M7; M5, M6 GREEN; M8 GREEN but vacuous at the skeleton: it asserts the 4 request log lines exist, and a 501 body carries no address), `n04-escalation` (32 of the 36 table rows: only the 4 member/viewer rows are GREEN; no-op, unknown-target, window-edge and the 3 same-request controls RED; the 3 table self-check tests GREEN), `n05-sole-owner` (all 5), `n06-last-owner-race` (all 3: no 200 winner), `n07-stale-authz` (all 4), `member-error-codes-http` (the 3 `org_busy` tests RED because a 501 answers at once; the DELETE-body test RED at its last step, `{}` -> 200), `shared-actor-integrity` (only the end-to-end "perform throws" test RED; the other 4 GREEN), `e1-happy-path` (the members read).

GREEN (16 files): everything else, including `n15-org-probing`, `p-b3-session-sliding`, `csrf-generated`, `n11`, `n13`, `n08`, the rest of the baseline files, and `session-aging`.

**Known risk on `session-aging` (and on every file that provisions an actor):** `provisionActor` throws unless the new user has exactly ONE session row after sign-up plus sign-in. If the verification link also signs the user in, that is TWO rows and these files fail in setup. I predict ONE row (the baseline flow signs in once). If wrong, the fix is in the provisioning, not in `setOnlySessionCreatedAtByUrl`.

Not predicted: wall time (new files add sign-ups: 8 per `openActors`, plus 1 to 3 per disposable org).

### 2.3 Observed: red run 1 (`m2c3-red1-api-unit.txt`, `m2c3-red1-api-integration.txt`) and red run 2 (`m2c3-red2-*.txt`)

Red run 1 exposed three defects in my OWN tests (not in the code under test). Each was fixed, and the red state was run again as red run 2; run 1 is kept raw.

| # | What run 1 showed | Cause | Fix |
|---|---|---|---|
| 1 | unit `route-cases.test.ts`: "a write naming a shared member must be unable to succeed" failed for an `unauthenticated` case (predicted GREEN) | my list of "cannot succeed" kinds omitted `unauthenticated` | added the kind and an assertion that such a case has no actor |
| 2 | `n03-matrix-http.test.ts` file-level failure in `afterAll`: "the md5 of the shared actors membership rows changed", at the skeleton, where no member route writes | `membershipDigestByUrl` covered a user's memberships in ANY org, and N03's matrix legitimately lets each shared actor `POST /api/orgs`, which adds a membership for them in a NEW org. A check that fires on a legitimate write would have been disabled by whoever first met it | the digest is scoped to the two fixture orgs (`m.org_id = ANY(...)`); a scope control in `shared-actor-integrity.test.ts` (a shared owner creates an org, the check still passes) pins the reason |
| 3 | `n04` same-request controls (demote, remove) and `n06`: "a row with the same unique key already exists" in `createOrgWithOwner` | the disposable org slug used `freshId().slice(0, 8)`; a UUIDv7 starts with a millisecond timestamp, so two orgs created in the same moment share it | `slice(-12)` (the random tail) |

Predictions that were wrong, besides the three defects:
- `errors.test.ts`: I predicted the "status and a code and nothing else" test GREEN. It loops over the three new classes as well, so it is RED until they are mapped (4 red there, not 3).
- `members-route.test.ts`: the whole error-mapping group is red (all 7 tests, including the pre-existing classes `ForbiddenError`, `NotFoundError`, `ConflictError`), because the skeleton handler never calls the repository, so no class is ever thrown. I had described only the new classes.
- `n04-escalation`: I predicted 32 of 36 table rows red. Observed 30: the two self rows of `member` and `viewer` are refused by `can()` before the handler, like the four "role without the action" rows (6 green rows, not 4). Together with 3 (no-op, unknown, window edge) and 3 (same-request) the file shows 36 failed of 45, as predicted for the non-table part.
- `members-list-http` M8: I predicted GREEN ("vacuous at the skeleton"). It is RED, because the test also asserts each list answers 200 before it inspects the log, which is the right behaviour: it cannot pass on a 501.

Observed totals, red run 2 (the clean red state):
- api unit: 2 failed files of 25 (`errors`, `members-route`), 20 failed / 475 passed (495). Prediction "2 failing files, 23 green": right.
- api integration: 12 failed files of 28, 72 failed / 137 passed (209), 55.68 s. The failing file set is exactly the 12 predicted. Every failure message is a `501 not_implemented` against the expected status/code (or the `perform()` guard not throwing on a 501): none is a setup, timeout or hook error.
- `session-aging.test.ts` GREEN: the predicted ONE session row per new actor held (`provisionActor` did not throw), so the provisioning needed no change.

## 3. Green run (handlers built, `mapRepoError` extended), predicted BEFORE the run

Implementation: `apps/api/src/routes/members.ts` (real handlers) and three `case`s in `apps/api/src/http/errors.ts`. `typecheck` passes. No change to any test between red run 2 and this run.

**Prediction:** api unit 495 passed in 25 files (red run 2 had 495 tests, 20 failed); api integration 209 passed in 28 files (red run 2 had 209 tests, 72 failed). Nothing skipped.

The tests I trust least, i.e. where a failure would more likely mean MY hand-written oracle disagrees with the real rules than that the code is wrong (each such failure will be analysed against `member-rules`, never "fixed" by editing the expectation to the output):
1. N04 rows whose expectation rests on my reading of R2/R3: `admin demotes member to viewer` -> 200, `admin removes member` -> 200, `admin promotes viewer to owner` -> 403 `forbidden` (not `reauth_required`).
2. N04 `owner "changes" own role to owner (no-op)` -> 403 (R0 before the no-op short cut, A33).
3. N06 loser statuses: cross-demote 403 `forbidden`, cross-remove 404 `not_found`, leave x leave 409 `last_owner`. A stale session cannot explain a loser (both are younger than 10 minutes, asserted every round).
4. N03 counts: audit +16 in total (4 + 4 + 8), `memberships` row count unchanged by the three writes.
5. `org_busy`: the wait is at least 2.5 s (the default `lock_timeout` is 3000 ms). If the stack's lock timeout is shorter than I believe, that assertion fails first.
6. M8: no `"email"` key, no `[email]` marker and no local part of an actor address in the captured lines (positive control: the body-logging probe leaves `[email]`).

### 3.1 Observed: green runs

- api unit (`m2c3-green-api-unit.txt`): 495 passed, 25 files. Prediction right.
- api integration, green run 1 (`m2c3-green1-api-integration-1-FAILED-test-filter-defect.txt`): 208 passed, 1 failed of 209. The single failure was M8 (`members-list-http`): "no request line was captured: the check would pass on nothing". Cause: a defect of MY TEST. The request logger runs the path through `scrub()`, and a 36 character UUID inside the path is a "long url-safe string", so the exact path `/api/orgs/<id>/members` is not in the log. The precondition guard did its job (the check refused to pass on an empty selection). Fixed by selecting on method, the `/members` suffix and status 200. Kept raw and labelled.
- api integration, green run 2 (`m2c3-green2-api-integration.txt`): **209 passed, 28 files, 67.55 s**. Baseline was 121 passed, 20 files, 40.17 s. The six trust-least items (N04 rows 1-2, N06 losers, N03 counts, `org_busy` wait, M8) all held as predicted; the only wrong prediction of this step was the one implied by M8 being green.
- N06 had its one green run inside green run 2 (3 schedules x 20 rounds, no repetition).

## 4. Sabotage runs, predicted BEFORE any of them

Method (as M2c-2): backup to the scratchpad, ONE change, whole api unit + whole api integration, `cp` restore, `cmp` proof, clean rerun. DB/core-source mutants (S21-S25, S1) also rebuild the `dist` of the package that was edited (and of `@driftguard/db` when core is edited) before the run and again after the restore. A mutant "survives" an assertion family when none of its tests fails; surviving is recorded, not fixed.

| ID | Change | Prediction: what fails (assertion) | Prediction: what survives |
|---|---|---|---|
| S13 | `errors.ts`: remove the `last_owner` case | unit `errors` (LastOwnerError row; the key-set test), unit `members-route` (`PATCH: LastOwnerError`, `DELETE and POST leave ...`); integration N05 `leave -> 409 last_owner` (500 internal_error), N05 two-owner and soft-removed tests, N06 leave x leave (loser code) | N04, N03, N07, list, error-codes |
| S17 | PATCH handler passes `new Date()` as `sessionCreatedAt` | unit `members-route` PATCH (same instant); N04 `owner grants owner (stale)`, `owner demotes owner (stale)` (200 where 403 `reauth_required`), window edge (16 min -> 200), same-request grant and demote | DELETE rows, N03, N05 |
| S17b | same, DELETE handler | unit `members-route` DELETE; N04 `owner removes owner (stale)`, same-request remove | PATCH rows |
| S14 | `reauth_required` mapped to 401 | unit `errors` (FreshSessionRequiredError), `members-route` (`PATCH: FreshSessionRequiredError`); N04: the 3 stale-owner rows, window edge, 3 same-request (`401 reauth_required` against `403 reauth_required`) | every `forbidden` row |
| S15 | remove the `org_busy` case | unit `errors` (OrgBusyError), `members-route` (`PATCH: OrgBusyError`); error-codes: both org_busy tests (500 internal_error against 503) | the GET-not-blocked test, DELETE-body test |
| S16 | DELETE declared `member:leave` | unit `members-route` declaration table; N03 denied cells for member and viewer on DELETE (a role that may leave reaches the handler: 400 against 403 for the invalid body, or the repository's 403 for a valid one) | N04 member/viewer rows MAY survive: the repository re-checks `can()` and answers 403 itself. Uncertain; recorded either way |
| S16b | DELETE declared `member:role_change` | unit `members-route` declaration table ONLY | everything in integration: `member:role_change` and `member:remove` have the same role set (owner, admin). Equivalent for the HTTP oracle by construction |
| S18 | PATCH handler targets `call.principal.userId` instead of the path's | unit `members-route` (user id from the PATH); N03 allowed PATCH cells (the owner/admin changing themselves: 403 against 200); N04 rows expecting 200 for PATCH; N07 | DELETE and leave rows |
| S19 | `leave` handler calls `members.remove` for the caller | unit `members-route` (leave calls the repository with no argument); N03 leave cells (R0 -> 403 against 200); N05 two-owner test; N07 | PATCH and DELETE rows |
| S20 | `leave` route declared `audit: 'member.removed'` | unit `members-route` declaration table. **Integration: I predict it SURVIVES N03**, because the repository writes the audit row itself with a fixed action (`emitAudit(... 'member.left')`, member-repos.ts), so the database holds `member.left` whatever the route declares. Plan said the same; the reason is now read from the source. If N03 fails instead, the door cross-checks the declaration and I was wrong | N03 (predicted) |
| S21 (db) | `list`: `withEmail = true` for every role | M1 member and viewer rows (email not null; the raw body contains `@`) | owner/admin rows, N03 |
| S22 (core) | `checkRoleChange`: delete the R2 line (admin limits) | N04 `admin promotes member to admin`, `admin demotes admin to member`, `admin promotes viewer to owner`? (R3 still stops owner targets: survives) | `admin removes admin` (that is `checkRemoval`, a different line); `admin ... owner` rows (R3) |
| S23 (core) | `checkRemoval`: delete the R4 line (remove owner needs a fresh session) | N04 `owner removes owner (stale)`, same-request `remove owner` | grant and demote stale rows |
| S24 (core) | `checkRoleChange`: delete R0 (`self`) | N04 `owner changes own role` (409 `last_owner` against 403: the sole owner of org A), `admin changes own role` and `admin promotes self to owner` (200 or 403 from R3: the admin is consumed), N05 `self demote`; N04 afterAll integrity check fires | DELETE self rows |
| S25 (db) | `remove`: delete the `emitAudit` | N03 `audit action member.removed` and exactly-the-declared-writes; N04 rows `admin removes viewer`, `owner removes viewer`, `owner removes owner (fresh)`... (audit delta 0 against 1); members-list M3 survives | leave, PATCH rows |
| S1 (db) | `lockAndVerifyActor`: delete `lockOrgForMembershipChange` | **N06 predicted to SURVIVE** (one process, short window; a green N06 would prove nothing). error-codes: all org_busy tests FAIL (no lock is taken, so the request does not wait: `200 -` against `503 org_busy`) | N06, N04, N05 |

Not repeated here (carried from M2c-2, no HTTP row): S6 (equivalent mutant), S18-CAS.

### 4.1 Observed (every run under `m2c3-sab-<ID>-api-unit.txt` / `-api-integration.txt`, core mutants also `-core-unit.txt`; each restore proven with `cmp`, `dist` rebuilt after every db/core mutant; clean rerun `m2c3-sab-clean-rerun-*`: unit 495 passed, integration 209 passed, 28 files)

| ID | Integration result | Unit result | Verdict against the prediction |
|---|---|---|---|
| S13 | 4 failed: N05 `leave -> 409` and the two-owner and soft-removed tests, N06 leave x leave | 4 failed (`errors` row + key-set, `members-route` x2) | **right** |
| S17 | 5 failed, all N04: grant-owner stale, demote-owner stale, window edge, 2 same-request | 1 (`members-route` PATCH instant) | **right** |
| S17b | 2 failed, N04: remove-owner stale, same-request remove | 1 (DELETE) | **right** |
| S14 | 7 failed, all N04 (3 stale-owner rows, window edge, 3 same-request) | 2 | **right** |
| S15 | 2 failed: both `org_busy` tests (error-codes) | 4 (I predicted 2: the key-set test and the DELETE/leave group also loop over `OrgBusyError`) | integration right; unit count **wrong** (4, not 2) |
| S16 | 3 failed: N03 `oracle-allowed` (the member cell's valid-body control: 403 against 200, because the oracle follows the DECLARED action `member:leave`) and 2 N01 mixed-id tests | 3 (declaration row, DELETE handler row, `route-cases` tenant-case count) | killed, but **not by the assertion I named** (N03 denied-403). N04 member/viewer rows survived, as I allowed |
| S16b | **0 failed, 209 passed** | 2 (declaration row, DELETE handler row) | **right: survives every integration test (equivalent for the HTTP oracle), killed only by the literal declaration test** |
| S18 | 22 failed in 8 files (N03 x2, N04 x13, N07 x2, N06 cross-demote, N01, N17, error-codes PATCH, shared-actor-integrity end-to-end) | 2 | **right** (N05 was not hit, which I had not claimed) |
| S19 | 6 failed (N03 oracle-allowed, N05 x3, N06 leave x leave, N17 leave variants) | 3 | right, except **N07 survived** (I had listed it): the mutated `leave` also answers 404 for a removed member |
| S20 | **0 failed, 209 passed** | 2 (declaration row; and an existing M2c-1 test "each entry's audit actions include the route's declared audit action", which I had not counted) | **right: survives N03** (the repository writes `member.left` itself). Plan reasoning confirmed from the source |
| S21 (db) | 2 failed: M1 member and viewer rows | 0 | **right** |
| S22 (core) | 2 failed, N04: `admin promotes member to admin`, `admin demotes admin to member` | 0 (core unit: 10 failed in the R0-R4 grid) | **right**, including "admin promotes viewer to owner survives" (R3) |
| S23 (core) | 2 failed, N04: `owner removes owner (stale)`, same-request remove | 0 (core unit: 1 failed) | **right** |
| S24 (core) | N04 `owner changes own role` (`200 -` against `403 forbidden`), N05 self demote and remove (`409 last_owner` against `403`), and a file-level failure in N04 `afterAll`: "a shared actor was consumed or changed: owner: role or active state changed" | 0 (core unit: 1 failed) | partly **wrong**: I predicted 409 for N04's owner row on the grounds that org A has one owner. By then earlier rows had added owners, so the shared owner demoted ITSELF with `200` (consumed), which the integrity check then caught as designed. The admin self rows still got 403 from R2/R3, not 200 as I wrote |
| S25 (db) | 6 failed: N03 `exactly the declared writes` (I named a different N03 test), N04 x5 (remove rows) | 0 | right in kind; **named test differs** |
| S1 (db) | **5 failed + a file-level failure.** N06: all three schedules produced `200 \| 200` (cross-demote at round 1, cross-remove and leave x leave at round 0); the suite-end `db:audit` guard (SP5) reported 3 violations, A1, one per schedule (orgs left with no owner); error-codes: both `org_busy` tests (`200 -` against `503 org_busy`) | 0 | **WRONG for N06: I predicted it would survive.** It did not. See below |

**S1, what the N06 result does and does not show.** One run, one observation per schedule: with the lock removed, the first or second round of each schedule produced two winners and left an org without an owner. That is a detection in a single process over loopback HTTP, which I had called unlikely ("short window"). It is NOT a detection rate (no repetition, by the owner's decision), and it says nothing about the clean tree except through the green run (60 rounds, no violation). Why it was easier than I assumed: each request does several statements inside the transaction (actor read, target read, CAS, recount), so two requests started together overlap on a real database even on one machine. The forced-schedule suite of M2c-2 stays the proof; this run shows the HTTP layer is a second, weaker, independent detector, not that it is equivalent.

**Survivors (known blind spots, recorded, not fixed):** S16b (a DELETE route declared with an action that has the same role set as the right one) and S20 (a wrong audit action on the declaration while the repository writes the real one). Both are caught only by the literal declaration test in `members-route.test.ts` (and, for S20, by the M2c-1 declaration-versus-`VALID_REQUESTS` unit test). N03 cannot see either, by construction.
