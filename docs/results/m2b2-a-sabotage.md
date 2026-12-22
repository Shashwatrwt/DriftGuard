# M2b-2a sabotage controls (2026-12-22)

Question: do the matrix and `withMember` tests actually depend on the checks they claim to test, or would they pass without them?

Method (one change at a time, same as `m2b1-sabotage.md`): copy the source file aside, apply ONE sabotage, run the named test file, record the
counts, restore from the copy, `diff` the restored file against the copy (empty for both files), `grep SABOTAGE` over `packages/` and `apps/`
(only the pre-existing M2b-1 control test `first-owner-guard.test.ts` matches). Raw outputs, in this order: `m2b2-a-sabotage-run.txt`
(S1 core, S1 db, S2, S3, S4, S5, S6, S7). Commands: `pnpm --filter @driftguard/core exec vitest run src/permissions.test.ts` and
`pnpm --filter @driftguard/db exec vitest run --config vitest.integration.config.ts test/integration/with-member.test.ts`
(S1 also rebuilds `@driftguard/core` because db consumes its `dist`; it was rebuilt again after the restore).

Baseline (no sabotage): core `permissions.test.ts` 57 of 57 pass; db `with-member.test.ts` 24 of 24 pass for S1 to S7 (`m2b2-a-green.txt` now shows 27 of 27: the three P-A2 tests were added before S8 and S9).

| #   | Sabotage                                                                     | Result                                                          | Which tests failed                                                                                                         |
| --- | ---------------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| S1  | `can()` returns `true`                                                       | core **21 failed**, 36 passed; db **10 failed**, 14 passed      | the oracle tests for every restricted action, the self-action, unknown-action and unknown-role tests; the DB forbidden tests |
| S2  | `withMember` never calls `can` (check replaced by a dead branch)             | db **10 failed**, 14 passed                                     | the forbidden-before-`fn` tests and the demotion variant                                                                   |
| S3  | `removed_at IS NULL` removed from the membership query                       | db **3 failed**, 21 passed                                      | exactly: removed member cannot enter; removal on the next call; re-adding                                                  |
| S4  | membership not required (no row: run as `owner`)                             | db **7 failed**, 17 passed                                      | cross-org entry, stranger/unknown org, unknown user, removed member, two I1 tests, N25 (NotFoundError leg)                 |
| S5  | role cached per (user, org) after the first read                             | db **3 failed**, 21 passed                                      | exactly the three I1 tests: removal, demotion, re-adding                                                                   |
| S6  | malformed org id no longer rejected early                                    | db **1 failed**, 23 passed                                      | exactly the malformed-org test (a `TypeError` surfaces instead of `NotFoundError`)                                         |
| S7  | `buildRepos` called before the membership check                              | db **1 failed**, 23 passed                                      | exactly the "no repositories are even built" assertion in the cross-org test                                               |

Added after review (2026-12-22):

| #   | Sabotage                                                                                         | Result                                                                                                                                                   | Which tests / checks failed                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S8  | the `'token:revoke'` row removed from `PERMISSIONS` (core `permissions.ts`)                      | `pnpm --filter @driftguard/core typecheck` and `pnpm typecheck` both **fail** (exit 2): `TS2741: Property '"token:revoke"' is missing in type ... but required in type 'Readonly<Record<Action, ...>>'` | the compiler (I2: "an action with no matrix row does not compile"); no test was needed. Raw output: `m2b2-a-sabotage-run.txt`, sections S8                                                  |
| S9  | `withMember` reads the org (`orgs.get()`) before the membership check (new P-A2 test)             | db **2 failed**, 25 passed (of 27)                                                                                                                       | the P-A2 statement-recorder test ("the membership read is the only statement on any table") and the S7 spy test; the control and the 0-rows test passed, as they should (they do not depend on this) |

S8 method: `cp` of `permissions.ts` aside (checked equal to the file first), delete the one row, run the two typechecks, restore with `cp`, `diff`
empty, `grep` shows the row back at line 80. The row removed (`token:revoke`) is a reserved M7 action; the single reported error is the
missing key in the record's type, i.e. the totality check.

Reading:

- Each security check is covered by at least one test that fails when it is removed, and S3, S5, S6 and S7 fail only the tests that name them
  (the target is isolated, not just "something broke"). The positive control (`a legitimate member gets in`) passed in S3, S5, S6 and S7.
- S1 and S2 are both needed: the core oracle (S1) would not notice a `withMember` that forgets to call `can` (S2), and the reverse.
- S5 shows what I1 protects: a cache keyed by (user, org) lets a removed member in until the process restarts.
- In S4 the positive control passes too, because the sabotage still reads a row for real members; what fails is every case that depends on
  a missing row being refused.

Not shown by these runs:

- S1 and S4 changed a lot at once; they prove the tests detect "no authorisation", not every partial weakening (for example a `can` that is wrong
  for one cell is caught by the per-action oracle rows, which S1 exercises only through "always true").
- S8 shows the compiler rejects a missing row; it does not show that the `ACTIONS` list and the `PERMISSIONS` keys cannot drift in the other
  direction (an extra key would be an excess-property error only for an object literal; the oracle totality test covers `ACTIONS`).
- An early draft of S3 (written but never run) used a filter that matches no row and would have broken the positive control too; it was replaced
  by the plain removal of the filter before any run, so no result above comes from it.
