# M2b-2a probes (2026-12-22)

No spec amendment is written in this sub-slice; these are the probes the plan said M2b-2a needs. They are assertions inside
`packages/db/test/integration/with-member.test.ts` (output in `m2b2-a-green.txt`), not separate scripts.

| Probe | Question                                                                                      | Result                                                                                                                                                                                                                                         |
| ----- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P-A1  | Is a valid UUID with no `auth_users` row handled as "no membership"?                          | **Yes.** `withMember` with a fresh UUID user in an existing org rejects with `NotFoundError`; no `23503` and no other database error appeared. Test: "P-A1: a valid user id with no auth_users row is simply no membership".                  |
| P-A2  | With `app.org_id` set to an org the user is not in, is the membership read empty (not an error), and is no tenant data read before the check? | **Yes, shown directly (strengthened 2026-12-22).** Three tests: (1) owner-role counts show org B holds rows in `memberships`, `orgs`, `projects` and `runs` (so "nothing came back" is not vacuous), and a recorder on the pool sees `"memberships"` and `"orgs"` statements when access is granted (the recorder works); (2) for a member of A entering B (`app.org_id` = B) the recorder lists every statement: exactly one touches a table, a `select ... from "memberships"`, no statement mentions any of the other ten tenant tables, the callback is not run, and the outcome is `NotFoundError`; (3) the owner role counts 0 `memberships` rows for that (org B, user) pair and more than 0 rows for org B overall, so the empty read is RLS and the filters hiding rows the caller has no right to, not a missing org. Sabotage S9 (an `orgs` read before the check) fails test (2) (`m2b2-a-sabotage.md`). |
| P-A3  | Does the order "membership first, repositories after" matter and can it be asserted?          | **Yes, by spy.** `buildRepos` is wrapped with `vi.fn` and must not be called when the membership is missing; sabotage S7 (repositories built first) fails exactly that assertion (`m2b2-a-sabotage.md`). No data access is needed to prove the ordering. |

Observations worth keeping:

- The fail-open skeleton run (`m2b2-a-red.txt`) failed 17 of 24 db tests and 39 core checks on assertions, not on missing modules. The 7 db tests
  that passed against the skeleton are structural or read-only: the repositories-are-bound-to-the-org test (RLS still isolates tenants, which is
  exactly why RLS alone is not authorisation), the vacuity guard, the two `org:read`/`project:read` rows of the forbidden table (every role may
  read), the "no membership write" tests (true of the skeleton too) and the concurrency interleaving test.
- P-A2 limit: the recorder sees statements the application sends through the pool connection (it wraps `client.query`). It would not see work
  done inside the database by a trigger or function (RLS policy subqueries included); I did not check for such objects on `memberships`
  beyond the policies in migration 0010.
- The SP5 guard (`db:audit` after every integration file, run when the test database is dropped) passed for the new file.
