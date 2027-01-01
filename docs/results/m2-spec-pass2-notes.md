# M2 spec amendment pass 2: notes

Branch `docs/m2-spec-amendments-2`, uncommitted. Docs only. `docs/M2_SPEC.md` edited; this file and the other `m2-spec-pass2-*` / `m2-handoffs.md` files are new. No code, test, migration, config, ADR (until the owner authorises one), `CLAUDE.md`, `PROJECT_PLAN.md` or `m2c*-notes.md` change. Amendment tags use the date 2026-12-29 (owner instruction; the system clock said 2026-12-28). Section numbers and the six step numbers of §4.1 are unchanged (section 5). Every statement below comes from a cited note, ADR 0017 item, code file, test file or run file; where the note was silent I say so.

Owner changes after the plan was approved: (1) the spec is one commit, so no `git add -p` grouping; (2) one verbose run of each integration suite was allowed (`m2-spec-pass2-verbose-*.txt`); (3) date 2026-12-29; (4) the owner saved the `db:audit` CLI output in `m2-spec-pass2-db-audit.txt`.

## 1. Amendments: section, old text, new text, source, contradiction

"Note" = `m2c1-notes.md` §6 (A16-A25), `m2c2-notes.md` §6 (A26-A37), `m2c3-notes.md` §6 (A38-A41). "ADR" = ADR 0017 item number. **CONTRADICTS** = the new text replaces an earlier statement of the spec; "extends/clarifies" = it does not.

| Id | Spec section(s) touched | Old text | New text | Source | Contradicts? |
| --- | --- | --- | --- | --- | --- |
| A16 | §7 table, new paragraph | four rows; A3 paragraph names three actions, no `details` | rows for `org.updated`, `project.created`, `project.updated` and the member actions with `details`, target types, canonical `fields` order, `archived` present exactly when listed | Note A16; ADR 33, 42; `packages/core/src/audit-details.ts` | no (completes A3) |
| A17 | §4.3 new table and paragraph | matrix names actions only | route table for org rename and four project routes; `project` shape; `archived` semantics; empty PATCH 400; non-UUID id 404 | Note A17; ADR 33; `apps/api/src/routes/projects.ts`, `org-update.ts` (read) | no |
| A18 | N01 | mixed-id case "(404)" | mixed-id on real project and member routes; 404 byte-equal to unknown sub-path; `own` GET-only | Note A18; ADR 13, 36 | no (extends) |
| A19 | §8 paragraph after A8 | declared writes = rows per table and audit per action | also declared UPDATEd columns; update ledger on `orgs`, `projects`, `memberships`; per-row md5 | Note A19; ADR 35; `docs/results/m2c3-notes.md` §2 (ledger extended to `memberships`) | no |
| A20 | N17 | "a body or header carrying another org id has no effect" | header/query change nothing on a valid write; an org id in a body at any level is 400 `invalid_body`, nothing written | Note A20; ADR 37; `n17-path-only-org` lines in the verbose API log | clarifies (old wording can be read as "ignored") |
| A21 | I4, §4.1 step 4 | "writes its audit event in the same transaction" (a convention) | door-bound audited repositories; same method name, two behaviours by door; contained by types and a generated test; rejected alternatives | Note A21; ADR 32; `packages/db/src/repo/member-repos.ts` (read) | no |
| A22 | §7 new paragraph | "M2c adds ... a forward-only migration" (singular) | two migrations: 0011 (5 actions) and 0012 (8 actions); plain DROP/ADD, scan under lock, fresh databases only | Note A22; ADR 34, 47; migration files listed | no (stale wording) |
| A23 | §7 paragraph, N24 row | "keeps N24 literal" per integration test | one DB-wide test, per-file version narrowed to org-creation actions | Note A23 (note has no further detail); `audit-actions-produced` lines in the verbose DB log (1 test) | soft: the per-file reading no longer holds |
| A24 | E1 row | "read the verification link from the dev sink" | `MemorySink`, same `EmailSink` interface; E1 as built renames/archives a project, renames the org, reads the member list and reads the audit trail back | Note A24; `docs/results/m2c3-notes.md` §2; header of `e1-happy-path.test.ts` | **yes (mild)**: "dev sink" |
| A25 | §4.5 new paragraph | silent | no rate limit or cap on project writes, unbounded lists, last-write-wins, retried PATCH writes a second audit event, removed member's other sessions live until M6 | Note A25 and `m2c1-notes.md` §5; `m2c2-notes.md` §5 | no |
| A26 | §4.4 last-owner row, new paragraph | "every role change or removal that touches an owner first locks the org row" | every member mutation locks first and unconditionally; actor and target read after the lock; reasons and cost | Note A26 and `m2c2-notes.md` §3.1; ADR 39-41; S2f file named in the spec | **YES** |
| A27 | §4.6, OQ6 row, §1.3 row | "every role, including viewer, sees co-members' emails" (open, default yes) | owner/admin see emails; member/viewer names only; statement shape; `EMAIL_VISIBLE_ROLES`; limit: the grant allows `email` | Note A27; ADR 45 | **YES** |
| A28 | §4.4 row, T2 row, N04 row | fresh session to **grant** owner | to grant **or revoke** owner; leave not gated | Note A28; ADR 43; `packages/core/src/member-rules.ts` (read) | **YES** |
| A29 | §4.3 new table | no member route contract | four routes with bodies and answers; `:userId` target; remove-self 403; same 404 for missing/removed/non-UUID/foreign; malformed id refused before the lock; DELETE carries `{}` | Note A29; ADR 51-53; `apps/api/src/routes/members.ts` (read) | extends rule 1 (remove-self) |
| A30 | §4.6 bullet, §9 | no migration numbers | 0012 and 0013 apart; 0013 content; §3.2 not touched | Note A30; ADR 45, 47; `0013_m2c2_auth_users_co_member_read.sql` (read) | no |
| A31 | §0 U7 row, §0 text, new §0 paragraph, §4.4, §9 ADR cell | lock half open; advisory-lock fallback; "0018 only if fallback used" | closed with the five probe results; fallback not used; 0018 not needed | Note A31; ADR 39; `m2c2-probe-u7-run1.txt` (read: 5 of 5 pass) | no (closes) |
| A32 | N06 row, §4.4 new paragraph | "two connections, each demotes the other concurrently (barrier)" | forced-schedule suite is the proof; loser status by schedule; HTTP N06 supplementary | Note A32; ADR 49, 57; header of `member-concurrency.test.ts` (read) | soft: "barrier" replaced |
| A33 | §4.3 paragraph | silent | no-op role change: 200 `changed:false`, no write, no audit | Note A33; ADR 41(5); `member-repos.ts` lines 203-205 | no |
| A34 | §7 rule A1 paragraph | "at least one membership row needs an active owner" | soft-removed sole owner reported; no rows not reported; detective only | Note A34; ADR 46 | no (clarifies) |
| A35 | §4.1 new paragraph after A5 | idempotency deferred for orgs and projects | none on member routes; deviation from CLAUDE.md approved per ADR 50 | Note A35; ADR 50 | extends D1 |
| A36 | §4.4 row, new paragraph | `now() - sessionCreatedAt <= 15 min` | `-60 s <= age <= 15 min`, inclusive, `clock_timestamp()` after the lock, invalid is stale | Note A36; ADR 43; `member-rules.ts` `isFreshSession` (read) | **yes**: one-sided inequality and `now()` |
| A37 | §4.2 new paragraph | silent | `memberLockTimeoutMs` door option; 55P03 to 503; no retry | Note A37; ADR 44; `packages/db/src/database.ts` lines 20-23, 53-64 (read) | no |
| A38 | N05 row, T3 row | "demote, remove, leave -> 409" | only leave is 409 over HTTP; others 403 before the recount | Note A38; ADR 56; header of `n05-sole-owner.test.ts` (read) | **YES** |
| A39 | §8 new paragraph | silent | member fixture never consumed; `provision`; three enforcement layers; S16b/S20 blind spot | Note A39; ADR 54, 58 | no |
| A40 | §4.1 step 4 | silent on member error codes | code is the contract; `last_owner` 409; `reauth_required` 403; `org_busy` 503 | Note A40; ADR 52; `apps/api/src/http/errors.ts` lines 52-60 (read) | no |
| A41 | §4.3 member table | silent | `{userId, name, email, role, joinedAt}`; `email` always present | Note A41; `routes/members.ts` `memberItem`; `members-route.test.ts` lines 260-303 | no (shape beyond `email` is from code and tests, not the note) |
| C10 | §4.4 heading text, §4.5 row, §7 "Emitted by" | `memberships` repository / `memberships.changeRole` | `members` repository on the door | ADR 48; `member-repos.ts` (`buildMembersRepo`) | corrects a name |
| C11 | header, §9 row and paragraph | M2c "remaining"; "0018 only if fallback" | M2c-1/-2/-3 delivered, PRs #27/#28/#29, migrations, exit-criteria pointer | `git log --merges` (merge commits 2efb26b, 474a35c, 3240ce2) | corrects status |
| C12 | §1.3 two rows | "keep, cuttable"; "first thing to cut" | delivered, nothing cut | Notes; ADR 45 | corrects status |
| C13 | §4.4 paragraph | "Fallback ... advisory lock" | fallback not needed or built | A31 | corrects status |
| OQ rows | §10.2 | open or recommendation only | OQ2, OQ3, OQ4, OQ5, OQ6, OQ10, OQ11 closed or marked decided with source; OQ1 marked still open | `packages/auth/src/options.ts` (`minPasswordLength: 12`), `apps/api/package.json` (`express 5.3.0`), A4, A9, A10, A27, A28, A36 | OQ6 contradicts the earlier recommendation (A27) |

Two things I did not do, so no row claims them: A3's own paragraph was not rewritten (A16 completes it), and no `details` schema for `member.added` was touched.

## 2. Contradictions with the previous spec (the four you named, plus the rest)

- **A26** the lock is unconditional (was: only when the change touches an owner).
- **A27** emails are role-dependent (was: every role; OQ6 default was "yes").
- **A28** revoking an owner also needs a fresh session (was: granting only).
- **A38** N05 wording is wrong over HTTP (was: demote, remove, leave all 409).
- Also: **A24** (dev sink), **A36** (one-sided `now()` inequality), and soft **A23**, **A32**, **A20**, **A35**.

## 3. Sweep scope (C10-C13) and what it did not cover

Re-read against the three notes, ADR 0017 items 32-59 and the code files named above: §1.3, §4.3-§4.6, §7, §8 (N01, N03-N07, N17, N22, N24, E1), §9, §10.2. **Not swept:** §2 beyond T2/T3, §5, §6, §3.1-3.4 (unchanged by M2c), D-M2 rows, §11. Absence of other stale text is not shown.

## 4. Not established

- The delivered-by PR numbers come from `git log --merges` (#27 `feat/m2c1-org-update-projects`, #28 `feat/m2c2-member-management`, #29 `feat/m2c3-member-routes`); the slice-to-PR mapping is by branch name, as in pass 1.
- A23's note is one line; the detail ("per-file narrowed to org-creation actions") is the note's wording and I did not re-read the per-file test.
- I did not re-read every cited test file. Where the text says "(read)" above I opened the file; for the others the statement rests on the note or ADR item cited.
- `docs/results/m2c2-sabotage-s2f-faithful-conditional-lock-with-S6m.txt` is cited in §4.4 as the S2f run; I confirmed it exists by name in `docs/results`, not its content.
- The §10.2 "closed" marks are my reading of the build; the owner may disagree for OQ3 (the absolute 7-day session) and OQ1.

## 5. Verification run in this pass (raw files `m2-spec-pass2-verify-*.txt`)

- **A-numbers once:** `m2-spec-pass2-verify-a-rows.txt` lists A1 to A41, one line each (41 lines, no repeat); 26 rows match A16-A41 and 4 rows match C10-C13 (counts from `grep -c`, run in the session; the numbers are also in the final report).
- **Headings:** `m2-spec-pass2-verify-headings-head.txt` vs `-after.txt`: 33 headings each, every number identical; the only difference is the text of the §4.4 heading (C10). No heading was added: pass 2 text in §12 is a bold paragraph, not a heading.
- **Steps:** `m2-spec-pass2-verify-steps.txt`: steps 1-5 of §4.1 (the bold ones, lines 210-214; step 6 is plain text "6. Business rules", line 215, so the bold-pattern grep does not list it) are all present in order; steps 1, 3, 4 and 5 are the ones code cites (`create-auth.ts`, `principal.ts`, `define-route.test.ts`, `with-member.ts`, `errors.ts`, `database.ts`, `repo/types.ts`, `with-member.test.ts`, `route-pipeline.test.ts`).
- **Citations:** `m2-spec-pass2-verify-citations.txt` is the full list of `§` citations in `apps` and `packages`. The M2 ones (api, auth, core, db M2 files) cite §0, §3.1, §3.2, §3.3, §3.4, §4.1 (steps 1, 3, 4, 5), §4.2, §4.3, §4.4, §4.5, §4.6, §5.1-§5.3, §6, §7, §8, §9, §10: each exists in the heading list. Citations in `packages/stats` and M1 files (for example `§8.3`, `§14`, `§2.6`) point at other specs and are out of scope.
- **§3.2 untouched:** `m2-spec-pass2-verify-spec-diff-u0.txt` has no hunk between old lines 136 and 158; `m2-spec-pass2-verify-db-unit.txt`: 10 files, 208 tests passed (the suite that parses §3.2).
- **Format:** `m2-spec-pass2-verify-format.txt`: only `PROJECT_PLAN.md` is reported (exit 1), as in every earlier run; the spec passes after `pnpm exec prettier --write docs/M2_SPEC.md`. `docs/results` is prettier-ignored.
- **Privacy:** see the final report and `m2-spec-pass2-privacy.txt`.
