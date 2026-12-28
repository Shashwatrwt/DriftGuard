# M2c-2 baseline predictions (written BEFORE the baseline runs)

Branch `feat/m2c2-member-management`, HEAD `2efb26b`, tree clean at the start. Source of the numbers: `docs/results/m2c1-notes.md` §1 (after M2c-1, uncommitted at that time, now merged).

| Run | Command | Predicted (files / tests) |
|---|---|---|
| core unit | `pnpm --filter @driftguard/core test:unit` | 10 / 155, all pass |
| db unit | `pnpm --filter @driftguard/db test:unit` | 9 / 192, all pass |
| db integration | `pnpm --filter @driftguard/db test:integration` | 39 / 640, all pass |
| api unit | `pnpm --filter @driftguard/api test:unit` | 22 / 427, all pass |
| api integration | `pnpm --filter @driftguard/api test:integration` | 20 / 121, all pass |
| auth unit / integration | `pnpm --filter @driftguard/auth test:unit` / `test:integration` | 25 / 20 tests (per M2c-1 notes), pass |
| `db:check` | `pnpm --filter @driftguard/db db:check` | prints "history consistent, generate produces no diff" |

Any difference from this table is recorded as found, not smoothed over. Known failure: `pnpm format:check` fails only on `PROJECT_PLAN.md`.

Earlier mistake, kept as evidence: `m2c2-baseline-core-unit-FAILED-empty.txt` was produced by `pnpm --filter @driftguard/core test`; core has no `test` script (it is `test:unit`), so pnpm matched nothing and printed nothing.

## Observed (appended AFTER the runs; raw files alongside)

| Run | Observed | Matches prediction |
|---|---|---|
| core unit | 10 files / 155 tests pass | yes |
| db unit | 9 / 192 pass | yes |
| db integration | 39 / 640 pass, 21.1 s | yes |
| api unit | 22 / 427 pass | yes |
| api integration | 20 / 121 pass, 32.7 s | yes |
| auth unit | 5 files / 25 pass | yes |
| auth integration | 8 files / 20 pass | yes |
| db:check | 'history consistent, generate produces no diff' | yes |
| db:audit | NOT RUN: DATABASE_MIGRATE_URL is not in the shell (and .env is never opened); the SP5 guard still runs db:audit after every integration file | n/a (see m2c2-baseline-db-audit-NOT-RUN-no-env.txt) |
| with-member.test.ts alone | 27 tests, 2.97 s | sizing only |
| privilege files diff | empty (git diff --stat of packages/db/drizzle and test/fixtures) | yes |

