# M2b-2b-2 sabotage checks

Procedure (as in 2b-1): copy the file to a scratchpad backup, apply **one** change, run the named file(s), record failed/passed, restore with `cp`,
`diff` against the backup (empty every time), `git status --short` shows only the intended files. For `packages/db/src` the db package was rebuilt after
the change (api consumes `dist`) and again after the restore. Counts are `failed / passed` of the named run. Raw log: `m2b2-b-2-sabotage-run.txt`
(every run, in order, including S2's two runs and S8's two integration runs).

| # | Sabotage | Test file(s) | Result |
| --- | --- | --- | --- |
| S1 | `execute` passes a hard-coded `org:read` to `withMember` (`can()` effectively skipped for the declared action) | N03 | 1 / 4 of 5: "oracle-denied: exactly 403". The allowed-role control still passes |
| S2 | `withMember` drops the `userId` filter on the membership read (db, rebuild) | N01, N15, N03 | run 1: N01 1 / 6 of 7 ("foreign-org", `expected 200 to be 404`); N03 and N15 failed in **actor setup** (`not permitted: project:create`, row-order dependent), 9 tests skipped. Run 2 (N15, N03): N03 1 / 4 of 5 (a `member` PATCH got 400, not 403); N15 failed in setup again. So S2 is an assertion-level proof for N01 and N03 only |
| S3a | org id read from `x-org-id` when present | N17 | 2 / 2 of 4 (own org with the other org named; foreign org with the own org named) |
| S3b | org id read from `?orgId=` when present | N17 | 2 / 2 of 4 |
| S4 | `withMember` answers 403 when the org row exists but the caller is no member (db, rebuild) | N15 | 2 / 2 of 4 (`expected 403 to be 404`, for the four-way comparison and for every generated route) |
| S5a | `projectRepo.get` drops the `org_id` filter (db, rebuild) | N01 | **0 / 7: passes, as predicted.** RLS alone still hides org B's project; the repository filter is a second layer, not the active one here |
| S5b | S5a plus owner SQL `ALTER TABLE projects DISABLE ROW LEVEL SECURITY` (temporary edits of `actors.ts` and `owner-url.ts`) | N01 | 1 / 6 of 7 ("mixed-id", `GET ... owner of A: expected 200 to be 404`). The leak needs both layers gone |
| S6 | both generators return no cases | N01, N03, N15, N17, path variants | 19 / 11 of 30; all five files fail their own non-empty or vacuity assertions. The 11 that pass are controls and snapshots that do not use the generator |
| S7 | `ROUTES` includes `PROBE_ROUTES` | N10 (unit) | 3 / 18 of 21: production stack has none, canary, static source guard |
| S8 | org route returns a constant `role: 'owner'` | org-route (unit); N01, N03, N17; N01 again | unit 1 / 2 of 3. Integration run 1: N17 1 / 15 of 16, **N01 and N03 did not fail** (they never read the role). N01's own-org control was then strengthened to check `org.id` and `role`; N01 now 1 / 6 of 7 (`expected 'owner' to be 'admin'`) |
| S9 | the probe PATCH no longer looks the project up (`repos.projects.get`) | N01 | 1 / 6 of 7: only the write-verb "mixed-id" fails (`PATCH ... [mixed-id] owner of A: expected 200 to be 404`); the foreign-org cases still pass, as they should |

| S10 | the probe PATCH performs `repos.projects.update(id, { name })` before returning (a write from a test-only route; `probe-routes.ts`) | N01, N03 | 2 / 10 of 12: exactly the two "no writes" tests fail (N01 "the owner-role snapshot is unchanged after every case above", N03 "the owner-role snapshot is unchanged"). The diff is in `projects` only (row count 2 both times, content hash changed). Every other N01 and N03 test still passes |
| S11 | an `x-leak: 1` header on the unknown-org 404 only. The API cannot tell unknown from non-member from request data, so this needed two edits: `withMember` throws `NotFoundError('org', 'unknown')` when the org row does not exist (db, rebuild), and the `registerRoutes` catch sets the header for that message (`define-route.ts`) | N15 | 2 / 2 of 4: both `sameResponse` comparisons fail with `header x-leak: (absent) vs 1` (the four-way comparison for the owner, and the generated foreign-org versus unknown-org comparison). The own-org and comparator controls still pass |

S10 and S11 were added after the first report, at the user's request. Both were restored with `cp`; `diff` against the backup was empty for
`probe-routes.ts`, `with-member.ts` and `define-route.ts`; the db package was rebuilt after S11's restore. A follow-up run of N01, N03 and N15 on the restored
tree: 3 files, 16 passed (last block of `m2b2-b-2-sabotage-run.txt`).

## Reporting notes

- **Tested but not sabotaged:** the owner-role no-writes snapshots in N17 and the path variants (S10 covered N01 and N03 only). The comparator has its own
  unit controls (`route-cases.test.ts`) but no sabotage of the masked-header list: S11 shows an added header is seen, but a leak hidden in `etag`, `date` or
  `x-request-id` would not be. The snapshots do not include `auth_sessions` (P-B3), so a write there is invisible to them. The hook-time records and P-B3/P-B5
  are measurements, not security tests.
- S5a is a result, not a failure of the method: it shows which layer of the two is doing the work for a mixed-id request.
- S2 is the only sabotage where setup, not an assertion, failed in part of the suites; the reason is above.
- The generated suites' own non-empty assertions and denied/allowed branch checks were exercised by S6; S9 shows the write-verb mixed-id case is not vacuous.
