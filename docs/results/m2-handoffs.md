# M2 hand-offs, consolidated (2026-12-29)

Sources: `m2c1-notes.md` (§4 one finding, §5 not established, §7 belongs to 2c-2), `m2c2-notes.md` (§5 not established, §7 handed to M2c-3), `m2c3-notes.md` (§5 not established, §7 handed on). The three files are unchanged and stay the historical record. Items found only in ADR 0017 and not in these notes are not added here (they stay in the ADR).

How to read: each row has an id, the item, every source bullet that states it (a duplicate is one row listing all its sources) and a status. **Target** is the milestone named by the source where it names one; where the sources name none, the target is marked "(proposed)" and is my placement, to be confirmed by the owner. Section 7 maps every source bullet to a row, so a missing item can be found. Section 6 lists what was handed on and has since been delivered.

## 1. M3 (eval runner, first user of the door for datasets, agents, runs)

| Id | Item | Sources | Status |
|---|---|---|---|
| H-01 | Idempotency keys: `POST /api/orgs` and `POST .../projects` are deferred to M3 (owner decision of 2026-12-22); the member routes have none by approved deviation (A35: retried `DELETE` or leave answers 404). **Conflict to resolve:** `PROJECT_PLAN.md` §7 lists "idempotency keys" under M7. | m2c1 §5 (lost updates, retried PATCH, no key on project create); m2c3 §7 | open |
| H-03 | The other write methods of the `withMember` door (datasets, agents, runs) are unaudited and listed as "pending" in the generated test (`member-repos-audit.test.ts`) until M3 declares their routes and audit actions | m2c1 §5 | open |

## 2. M6 (dashboard, invitations, session management)

| Id | Item | Sources | Status |
|---|---|---|---|
| H-04 | Session revocation for removed members: a removed member loses the org, not the login, and their other sessions stay valid until M6 (N07 asserts `GET /api/me` stays 200 and the org answers 404) | m2c2 §5; m2c3 §5, §7 | open |
| H-05 | Pagination of the member list; the project list is unbounded too (no large-org measurement) (target proposed: M6, the dashboard) | m2c1 §5; m2c2 §5; m2c3 §5, §7 | open |
| H-21 | No browser testing: CSRF and cookies were exercised with crafted headers only (target proposed: M6 Playwright e2e) | m2c1 §5; m2c2 §5; m2c3 §5 | open |
| H-28 | A future invitation-accept path adds members only, but must take the same org lock if it can ever change a role | m2c2 §5 | open |

## 3. M7 (API tokens, CLI and Action, Redis)

| Id | Item | Sources | Status |
|---|---|---|---|
| H-06 | OQ13: how token-authenticated requests are exempted from the cookie CSRF guard; constraint: a request with both a cookie and a token must not skip the guard while authenticating by cookie | m2c1 §7; m2c2 §7 (open); m2c3 §7 | open |

Items already recorded in the spec for M7 (OQ8, OQ9, Redis limiter state, CLI uses tokens not cookies) are in `docs/M2_SPEC.md` §10.2 and ADR 0017; they are not in the three notes and are not repeated.

## 4. M9 (hardening, deploy, load)

| Id | Item | Sources | Status |
|---|---|---|---|
| H-07 | No rate limit and no cap on project writes or on the number of projects | m2c1 §5 | open |
| H-08 | `lock_timeout` default (3000 ms) is a design parameter: measure under load; only 15 s and 400 ms are exercised, the 503 test asserts a lower bound (2.5 s) and no upper bound; no `Retry-After` | m2c2 §5, §7 (open); m2c3 §5, §7 | open |
| H-09 | Multi-process behaviour: every concurrency test is one Node process to one Postgres; the lock is a database lock, so it should hold across processes (argued, not tested) | m2c2 §5; m2c3 §5 | open |
| H-10 | Migrations 0011, 0012 and 0013 ran on fresh Testcontainers databases only; 0011 and 0012 take a lock on `audit_events` and scan it; for a large table the real fix is two transactions (a runner change) | m2c1 §5; m2c2 §5 | open |
| H-12 | Freshness: the 15 min window and 60 s skew are design parameters; Better Auth writes `created_at` with the API clock and the repository judges with the database clock; skew between them is not modelled; session aging in tests writes a column no route can | m2c2 §5; m2c3 §5 | open |
| H-29 | An org rename contends with member mutations (same row lock); measured only as "blocks", no latency (target proposed: M9) | m2c2 §5 | open |

## 5. Harness and backlog (no milestone named by the sources)

| Id | Item | Sources | Status |
|---|---|---|---|
| H-02 | Lost updates: last write wins, no `ETag` or `If-Match`; a retried `PATCH` writes a second audit event (target proposed: with H-01) | m2c1 §5 | open |
| H-11 | The update ledger trigger works only with the Testcontainers harness role; owner-role reads rely on the harness role having `BYPASSRLS`; not run against any other deployment | m2c1 §5 | open |
| H-13 | Remove `orgs.create` from the `withMember` door (it is still exposed; the base `orgs` repository is spread into `MemberRepos`) | m2c1 §7; m2c2 §7; m2c3 §7 | open |
| H-14 | Retire `seedMemberByUrl` and `setRoleByUrl` where a route now exists; N04 and N07 still use the harness on purpose because a seeded user never signs in | m2c1 §7; m2c2 §7; m2c3 §7 | open |
| H-15 | Trigger hardening: the last-owner invariant is detective in the database (rule A1); a trigger that takes the same org lock is the only DB-enforced option and was not built | m2c2 §5, §7 (open); m2c3 §7 | open |
| H-16 | The CAS (`AND role = <observed>`) survives every forced schedule when removed (the lock covers them) and is killed only by a statement-text test, which asserts SQL text, not behaviour | m2c2 §7 (open), §3 | open |
| H-17 | Two oracle blind spots: S16b (`DELETE` declared with `member:role_change`) and S20 (leave route declaring the wrong audit action) survive all 209 integration tests and are killed only by the literal table in `members-route.test.ts` | m2c3 §5 | open |
| H-18 | The CAS conflict (`conflict`, 409) is unreachable over HTTP; mapped and unit-tested only | m2c3 §5 | open |
| H-19 | Email visibility: the column grant allows `email` for every role, only the statement shape stops it (recorder test at DB level); in logs, absence is shown by marker and key with a positive control, not by searching for the raw address | m2c2 §5; m2c3 §5 | open |
| H-20 | `DELETE` carries a JSON body `{}` because the CSRF guard needs a JSON content type; server side only is tested; a proxy, gateway or client library that drops bodies on `DELETE` gets a 400 | m2c2 §7; m2c3 §5 | open |
| H-22 | 404 timing equality is not asserted (status, body and headers only) | m2c1 §5 | open |
| H-23 | `.refine()` on a strict `PATCH` body works under the strictness walker; other refinements or transforms are untested | m2c1 §5 | open |
| H-24 | Audit rows carry no request id (`request_id` is NULL, as for `org.created`) | m2c1 §5 | open |
| H-25 | `archived_at` uses the API clock, not the database's | m2c1 §5 | open |
| H-26 | Stats provenance `codeSha256` moved because core `src` changed; stats evidence was not re-run (target proposed: the stats milestone, M5) | m2c1 §5 | open |
| H-27 | No per-field permission: an admin can rename the org (the N03 oracle allows owner and admin for `org:update`) | m2c1 §5 | open |
| H-30 | The concurrency suite uses a hand-written serial model written by the same author as the rules; a shared misunderstanding would not be caught | m2c2 §5 | open |
| H-31 | The 200-operation stress test is supplementary and can pass by luck; it is not part of the proof | m2c2 §5 | open |
| H-32 | Timing-based tests (a 1.2 s lock holder, a 400 ms lock timeout) passed on one machine; per-file timing of the concurrency suite on slower CI is unknown | m2c2 §5, §7 (open) | open |
| H-33 | N06 over HTTP: one green run (60 rounds) and one lock-removed run; an observation, not a detection rate; a second observation if a rate is wanted | m2c3 §5, §7 | open |
| H-34 | Per-file wall times and hook times of the integration suite were not captured (it got 67% slower, 40 s to 67 s); no hook time was compared with the 120 s `hookTimeout` | m2c3 §1, §5, §7 | open |
| H-35 | Hand counts in the M2c-3 plan were confirmed by runs; upper-case UUIDs in `PATCH`/`DELETE` paths match case-insensitively (observed in path-variants, not a guarantee) | m2c3 §5 | open |
| H-36 | Harness exceptions stay: owner-role seeding of users and memberships, session aging, lock holding; seeded targets never sign in | m2c3 §5 | open |
| H-37 | `pnpm lint`, `typecheck` and `build` are OOM-killed at default Turborepo parallelism under a 2 GB cap and pass with `--concurrency=1` | m2c1 §4 | open |
| H-38 | The M2c-2 plan listed "HTTP rows of S5-S8, S10, S11" as M2c-3 sabotage; M2c-3 ran S13-S25 and S1. The notes do not say which of S21-S25 are those rows, so whether each was covered is not confirmed | m2c2 §7 | open (to confirm) |

## 6. Handed on and since delivered (kept so nothing is dropped silently)

| Id | Item | Sources | Delivered by |
|---|---|---|---|
| C-01 | `GET /members` and the `auth_users` co-member policy | m2c1 §7 | policy: M2c-2 (migration 0013); route: M2c-3 |
| C-02 | role change, remove, leave, target rules, last-owner lock, N04-N07, N22, the U7 lock probe, `db:audit` rule A1 | m2c1 §7 | M2c-2 (DB layer), M2c-3 (HTTP) |
| C-03 | migration 0012 (`member.*` audit actions) | m2c1 §7 | M2c-2 |
| C-04 | rewrite of the `with-member.test.ts` "no membership write" pin | m2c1 §7 | M2c-2 (ADR 0017 item 48) |
| C-05 | a `members` repository on the door | m2c1 §7 | M2c-2 |
| C-06 | the GET-only `own` rule applies to member routes too | m2c1 §7 | applied in M2c-3 (A18; ADR 0017 item 36) |
| C-07 | the four member routes | m2c2 §7 | M2c-3 |
| C-08 | `mapRepoError` cases `last_owner`, `reauth_required`, `org_busy`, `conflict` | m2c2 §7 | M2c-3 (ADR 0017 item 52) |
| C-09 | generated suites: `member` fixture kind, provisioning before the N03 snapshot, ledger on `memberships`, hand-edited lists in N17 and path-variants | m2c2 §7 | M2c-3 |
| C-10 | HTTP tests: N01, N03 audit counts, N04, N05, N06, N07, N17 body variants, list shape per role, E1 | m2c2 §5, §7 | M2c-3 |
| C-11 | sabotage S13 and S17 | m2c2 §7 | M2c-3 (`m2c3-sab-S13-*`, `m2c3-sab-S17-*`); the other rows: see H-38 |
| C-12 | the gate for migration 0013 through the real sign-up flow | m2c2 §7 | M2c-3 (E1, N07) |
| C-13 | run the `db:audit` CLI against a migrated database | m2c2 (never run); m2c3 §7 | the owner: `m2-spec-pass2-db-audit.txt` ("0 violations (8 rules checked)", exit 0; the file does not name the database) |
| C-14 | U7 lock half | m2c1 §7 | M2c-2 (spec amendment A31) |

## 7. Count and mapping (check that nothing vanished)

Source bullets read: m2c1 §4 (1: lint OOM), §5 (11), §7 (9); m2c2 §5 (14), §7 (9); m2c3 §5 (13), §7 (5): **62**.

| Source | Bullet | Row |
|---|---|---|
| m2c1 §4 | lint OOM under the 2 GB cap | H-37 |
| m2c1 §5 | lost updates / retried PATCH / no key on project create | H-01, H-02 |
| m2c1 §5 | no rate limit or cap on project writes; list unbounded | H-07, H-05 |
| m2c1 §5 | `.refine()` and other refinements | H-23 |
| m2c1 §5 | update ledger only with the harness role | H-11 |
| m2c1 §5 | audit rows carry no request id | H-24 |
| m2c1 §5 | `archived_at` API clock | H-25 |
| m2c1 §5 | stats provenance moves | H-26 |
| m2c1 §5 | 404 timing; no browser | H-22, H-21 |
| m2c1 §5 | other door write methods unaudited | H-03 |
| m2c1 §5 | no per-field permission | H-27 |
| m2c1 §5 | CHECK change on fresh databases only | H-10 |
| m2c1 §7 | GET /members and policy; role change etc.; migration 0012; with-member pin; members repository; GET-only own rule; U7 | C-01 to C-06, C-14 |
| m2c1 §7 | `orgs.create` still on the door | H-13 |
| m2c1 §7 | harness `seedMemberByUrl`/`setRoleByUrl` | H-14 |
| m2c1 §7 | OQ13 | H-06 |
| m2c2 §5 | multi-process | H-09 |
| m2c2 §5 | `lock_timeout` default | H-08 |
| m2c2 §5 | freshness | H-12 |
| m2c2 §5 | A1 is detective | H-15 |
| m2c2 §5 | email projection is API level | H-19 |
| m2c2 §5 | migrations 0012 and 0013 on fresh databases | H-10 |
| m2c2 §5 | removed member's sessions valid | H-04 |
| m2c2 §5 | pending invitations | H-28 |
| m2c2 §5 | org rename contends | H-29 |
| m2c2 §5 | member list unbounded | H-05 |
| m2c2 §5 | hand-written serial model | H-30 |
| m2c2 §5 | stress test | H-31 |
| m2c2 §5 | timing tests | H-32 |
| m2c2 §5 | no browser, no HTTP-level evidence | H-21, C-10 |
| m2c2 §7 | routes; `mapRepoError`; generated suites; HTTP tests | C-07 to C-10 |
| m2c2 §7 | sabotage S13, S17, HTTP rows | C-11, H-38 |
| m2c2 §7 | gate for 0013 | C-12 |
| m2c2 §7 | DELETE with a JSON body | H-20 |
| m2c2 §7 | cleanup: `orgs.create`, harness exceptions | H-13, H-14 |
| m2c2 §7 | open: OQ13, lock-timeout default, trigger, statement-text CAS test, per-file timing | H-06, H-08, H-15, H-16, H-32 |
| m2c3 §5 | single process | H-09 |
| m2c3 §5 | N06 detection rate | H-33 |
| m2c3 §5 | DELETE JSON body | H-20 |
| m2c3 §5 | no browser | H-21 |
| m2c3 §5 | `lock_timeout` under load | H-08 |
| m2c3 §5 | freshness | H-12 |
| m2c3 §5 | `conflict` unreachable | H-18 |
| m2c3 §5 | email in logs | H-19 |
| m2c3 §5 | two oracle blind spots | H-17 |
| m2c3 §5 | harness exceptions | H-36 |
| m2c3 §5 | unpaginated list; removed members' sessions | H-05, H-04 |
| m2c3 §5 | hand counts; upper-case UUID paths | H-35 |
| m2c3 §5 | hook time | H-34 |
| m2c3 §7 | `orgs.create` and harness seeds | H-13, H-14 |
| m2c3 §7 | session revocation, pagination, idempotency for member routes | H-04, H-05, H-01 |
| m2c3 §7 | trigger hardening, OQ13, run `db:audit` | H-15, H-06, C-13 |
| m2c3 §7 | `lock_timeout` latency, second N06 observation | H-08, H-33 |
| m2c3 §7 | per-file wall times and hook times | H-34 |

Rows: 38 open (H-01 to H-38, all ids used) and 14 delivered (C-01 to C-14). Several source bullets name two or three items (they appear in more than one row above), and a row that several notes state lists all of them (duplicates merged, none dropped). All 62 bullets are in the mapping; the counts of rows were made by listing the ids, not by a script.
