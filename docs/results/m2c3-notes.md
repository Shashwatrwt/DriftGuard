# M2c-3 notes: member HTTP routes and their generated suites

Branch `feat/m2c3-member-routes`. Nothing here is committed by me; the owner commits. Every number below comes from a file in `docs/results/m2c3-*` (predictions and their outcomes: `m2c3-predictions.md`).

## 1. Before and after (test counts, measured)

| Suite | Baseline (`m2c3-baseline-*`) | Now | Evidence |
|---|---|---|---|
| api unit | 427 passed, 22 files | **495 passed, 25 files** | `m2c3-green-api-unit.txt`, `m2c3-sab-clean-rerun-api-unit.txt` |
| api integration | 121 passed, 20 files, 40.17 s | **209 passed, 28 files, 67.55 s** (67.42 s on the clean rerun) | `m2c3-green2-api-integration.txt`, `m2c3-sab-clean-rerun-api-integration.txt` |
| core unit | 334 | 334 | `m2c3-gate-core-unit.txt` |
| db unit | 208 | 208 | `m2c3-gate-db-unit.txt` |
| db integration | 890 + 1 skipped, 44 files | 890 + 1 skipped, 44 files | `m2c3-gate-db-integration.txt` |
| auth unit / integration | 25 / 20 | 25 / 20 | `m2c3-gate-auth-*.txt` |

Gates: `lint`, `typecheck`, `build` (all with `--concurrency=1`): 8, 8 and 5 tasks successful. `db:check`: "history consistent, generate produces no diff". `format:check`: fails only on `PROJECT_PLAN.md` (known, not editable by me). `db:audit` CLI was NOT run (it needs `DATABASE_MIGRATE_URL`, and `.env` is never opened); rule A1 is checked by the SP5 guard after every integration file, which is how S1 was seen (section 4).

The integration suite got 67% slower (40 s to 67 s). Not measured per file: the default reporter prints no per-file time and the `openActors` hook time was not captured (`m2c3-predictions.md` §1.1). The added cost is sign-ups (8 per `openActors`, plus 1 to 3 per disposable org, the N06 rounds) and the 3.0 s `org_busy` waits.

## 2. What was built

- `apps/api/src/routes/members.ts`: `GET /members`, `PATCH /members/:userId`, `DELETE /members/:userId`, `POST /leave` (ADR 0017 items 51-53). `mapRepoError` gains `last_owner` (409), `reauth_required` (403), `org_busy` (503).
- Test support: the `member` fixture kind, `provision` inside `VALID_REQUESTS`, `provisionMatrix`, disposable actors/targets/orgs (`actors.ts`), session-age helpers (`aging.ts`), request helpers (`members-http.ts`), the `perform()` guard and `assertSharedActorsIntact` (amendment 1).
- Generated suites updated: N01 (mixed-id on PATCH and DELETE, foreign-org on all four), N03 (oracle rows, success counts, provisioning, update ledger incl. `memberships`), N17 and path-variants (6 write routes, `fillPath`, no `:` left), N15, P-B3 (integrity check). N10-N12, CSRF and strictness picked the routes up from the registry.
- New suites: `session-aging`, `members-list-http` (M1-M8), `n04-escalation` (36 rows, no-op, unknown targets, window edge, 3 same-request controls), `n05-sole-owner`, `n06-last-owner-race` (supplementary), `n07-stale-authz`, `member-error-codes-http` (`org_busy`, DELETE body), `shared-actor-integrity`; unit: `errors`, `members-route`, `fixture-consumption-guard`; E1 gains the members read (the only gate for migration 0013 through the real sign-up flow).
- Harness (`packages/db/test/harness/owner-url.ts`, test code): `seedUserByUrl`, `readSessionCreatedAtByUrl`, `setOnlySessionCreatedAtByUrl`, `sessionDigestsWithoutCreatedAtByUrl`, `readMembershipsByUrl`, `readActiveMembersByUrl`, `activeOwnerCountByUrl`, `membershipDigestByUrl`, `holdOrgLockByUrl`. No file in `packages/db/src` or `packages/core/src` was changed (`git status` is empty for both after the sabotage runs).

## 3. Findings (what the plan or I got wrong, found by running)

1. **Red run 1 found three defects in my own tests** (`m2c3-predictions.md` §2.3): `unauthenticated` missing from the "cannot succeed" kinds; the integrity digest covered memberships in ANY org (N03 lets a shared actor create a new org, so a legitimate write tripped it: a check that fires on legitimate work gets disabled by the first person who meets it); the disposable org slug used the first 8 characters of a UUIDv7, which is a timestamp. All three were fixed in the TESTS and the red state was rerun (red run 2, 12 files, 72 failures, every message a `501` against the expected status).
2. **Self and admin-on-owner refusals are repository rules, not `can()`.** My plan said they were "green at the skeleton"; only a role without the action (member, viewer) is refused before `run`. Wrong prediction, corrected before the red run.
3. **The log scrubber masks a UUID in the logged path.** The M8 precondition ("at least four request lines captured") failed on the first green run and refused to pass on an empty selection. Fixed in the test (select by method, suffix, status); recorded as a green run 1 failure.
4. **N06 over HTTP detects the lock-removed mutant**, against my prediction (ADR 0017 item 57, section 4 below).
5. **S24 surprised me in the other direction:** by the time the N04 self row ran, org A had several owners, so the shared owner demoted itself with 200 rather than hitting the last-owner rule. The integrity check caught the consumed shared actor in `afterAll`, as designed.
6. **N03 follows the declared action.** S16 (DELETE declared `member:leave`) was killed by the N03 allowed-cell control for a member (403 against the oracle's 200), not by the denied-cell test I predicted; and the same property is why S16b survives.

## 4. Sabotage summary (full table with predictions: `m2c3-predictions.md` §4 and §4.1)

16 mutants (S13, S14, S15, S16, S16b, S17, S17b, S18, S19, S20, S21, S22, S23, S24, S25, S1; S21-S25 and S1 in db/core source, with a `dist` rebuild before and after each, restores proven with `cmp`). 14 were killed by at least one integration test; **two survive every integration test and are killed only by unit tests (S16b, S20)**. S1 (lock removed): N06 failed in all three schedules in the first or second round (`200 | 200`), the end-of-suite `db:audit` guard reported 3 A1 violations, and both `org_busy` tests failed. That is one run and one observation per schedule, not a detection rate. Prediction accuracy: fully right for 10 of 16 (S13, S14, S16b, S17, S17b, S18, S20, S21, S22, S23); partly wrong for 5 (S15 unit count, S16 and S25 the name of the killing test, S19 N07 survived, S24 which N04 rows fail and why); **wrong for 1: S1 (N06 survived in my prediction, it failed)**.

## 5. Not established

- **Single process.** Every request comes from one Node process to one Postgres. Multi-process behaviour rests on the lock being a database lock; argued, not tested.
- **N06's detection rate.** One green run (60 rounds) and one S1 run. The S1 result is an observation, not a probability of detection, and the clean tree's 60 clean rounds do not prove the absence of a race. The forced-schedule suite (M2c-2) is the proof.
- **DELETE with a JSON body**: server side only. No proxy, gateway or client library that drops DELETE bodies was tried.
- **No browser.** CSRF is exercised with crafted headers, not a real browser.
- **`lock_timeout` under load**: one 503 test per route at the default 3000 ms with the lock held by a harness connection; the lower bound (2.5 s) is asserted, there is no upper bound and no latency measurement; no `Retry-After`.
- **Freshness** is a design parameter (15 min, 60 s skew). Better Auth writes `created_at` with the API clock, the repository judges with the database clock; skew is not modelled. Aging via the owner role writes a column no route can.
- **`conflict` (the CAS)** is unreachable over HTTP; mapped and unit-tested only.
- **Email in logs**: absence is shown by marker and key with a positive control, not by searching for the raw address (the scrubber would hide one). A leaked address in a field the scrubber does not see is out of scope.
- **Two oracle blind spots** (S16b, S20), covered only by the literal declaration table.
- **Harness exceptions**: owner-role seeding of users and memberships, session aging, lock holding. Seeded targets never sign in.
- **Unpaginated member list**, no large-org measurement. A removed member's other sessions stay valid until M6 (N07 asserts `GET /api/me` stays 200 and the org answers 404).
- **My hand counts** (36 tenant cases per side, 32 matrix cases, +16 audit rows) were confirmed by runs, not assumed. A DELETE or PATCH `:userId` in upper case is matched case-insensitively by Express and by the UUID cast: observed in path-variants, not a guarantee.
- **Hook time** of the heavier `beforeAll` blocks was not measured against the 120 s `hookTimeout`; no run came near it (the slowest whole file ran in seconds), but no number was recorded.

## 6. Proposed spec amendments (NOT applied; `docs/M2_SPEC.md` untouched; A26-A37 are M2c-2's)

- **A38 (N05 wording).** "sole owner: demote, remove, leave -> 409" holds over HTTP only for **leave**. Self demote/remove is 403 `forbidden` (R0) and an admin acting on the sole owner is 403 `forbidden` (R2/R3), before the last-owner recount. N05 should read: "sole owner: leave -> 409 `last_owner`; demote or remove of the sole owner by themselves or an admin -> 403; no row or audit event changes".
- **A39 (test fixtures).** The `member` fixture kind is the org's viewer actor and is never consumed by a request that can succeed; a route that consumes state declares `provision` next to its `VALID_REQUESTS` entry, and a member-param write without one fails the generated suites (ADR 0017 item 54).
- **A40 (error codes).** `reauth_required` and `forbidden` are both 403; the code is the contract. Clients and tests switch on `error.code`. `org_busy` is 503 without `Retry-After`; `last_owner` is 409.
- **A41 (list shape).** `GET /members` always carries the `email` key: a string for owner and admin, `null` for member and viewer.

## 7. Handed on (found, not built)

- Remove `orgs.create` from the member door; retire `seedMemberByUrl`/`setRoleByUrl` where a route now exists (N07 and N04 still use the harness for passive targets, deliberately, because a seeded user never signs in).
- Session revocation for removed members (M6); pagination of the member list; idempotency keys for member routes (A35: a retried DELETE or leave answers 404, tested in N07).
- Trigger hardening and OQ13 (M2c-2 hand-offs, unchanged); run `pnpm --filter @driftguard/db db:audit` yourself against a migrated database (I did not).
- A latency measurement of `lock_timeout` under load, and a second N06 observation if you want a rate (you chose not to loop it).
- Per-file wall times and hook times for the integration suite (the reporter does not print them; `PROBE_LOG` records hook times).
