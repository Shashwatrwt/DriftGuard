# M2b-2b-2 probes and findings

Raw output: `m2b2-b-2-probes-run.txt` (P-B3, P-B5), `m2b2-b-2-path-variants-and-hook-times.txt`, `m2b2-b-2-red.txt`, `m2b2-b-2-green.txt`.
Nothing here is a number from memory. Probes ran before any ADR text or amendment proposal was written.

## P-B3: do our GET routes write `auth_sessions`?

Probes: `apps/api/test/integration/p-b3-session-sliding.test.ts` (our routes) and `packages/auth/test/integration/p-b3-refresh-option.test.ts`
(which switch makes `getSession` read-only). Rows are read by owner-role SQL (expiry and update time only, never the token). Better Auth 1.7.31;
`updateAge` 1 d, `expiresIn` 7 d (the shipped values). "Aged" means `expires_at` set to now + 5 d, i.e. older than `updateAge`.

| Measurement | Observed |
| --- | --- |
| Fresh session, `GET /api/me` x2 and `GET /api/orgs/:orgId` x2 | row unchanged; no `Set-Cookie` |
| Control: Better Auth's own `GET /api/auth/get-session` on an aged session | `expires_at` moved from now+5 d to now+7 d (so the aging helper works); response carried 1 `Set-Cookie` |
| Aged session, `GET /api/me` | `expires_at` now+5 d to now+7 d, `updated_at` moved to now. **Our route wrote `auth_sessions`.** Our response carried 0 `Set-Cookie` |
| Aged session, `GET /api/orgs/:orgId` | the same: `expires_at` and `updated_at` moved; 0 `Set-Cookie` |
| Per-call `getSession({ query: { disableRefresh: true } })` on an aged session | no change to the row; the session still authenticates |
| Option `session.disableSessionRefresh: true` (second instance, same secret, pool, database) | no change to the row; the session still authenticates |
| Default instance (control in the same probe) | slid |

What this establishes: `resolvePrincipal` runs Better Auth's refresh logic, so **every authenticated route of ours, `GET` included, can write
`auth_sessions` once a session is older than `updateAge`**, and the new expiry reaches the database but not the browser (our responses send no
cookie, so the cookie keeps the lifetime it was issued with). It does not establish what the browser cookie's lifetime does in practice (no browser
was involved). `deferSessionRefresh` was not measured (it changes what POST means and returns `needsRefresh` to the caller).

Consequence for I5 ("No route of ours is exempt"): as worded today it is false for the session table. Two honest options, for the owner
(**amendment A4, proposed in the final report, not written**): (a) reword I5 to "safe methods never mutate tenant data; the sliding session expiry
written by `resolvePrincipal` is a documented exception that applies to every authenticated route"; (b) keep I5 and set
`session.disableSessionRefresh` (or call `getSession` with `disableRefresh`), which the probe shows works, at the price of dropping the sliding
expiry that spec §5.1 chose ("7 d / 1 d, expiry slides on use"), so a session would end 7 d after sign-in whatever its use. The probe decides
the facts, not which option.

Effect on N01: the owner-role snapshot covers every tenant table and `auth_users`, `auth_accounts`, `auth_verifications`. `auth_sessions` is left out
because a request from an aged session legitimately writes it; N01 and N03 use fresh sessions only, and P-B3 shows fresh sessions are untouched, but
that claim is made here, not asserted by the snapshot.

## P-B5: unknown org versus non-member org

`apps/api/test/integration/n15-org-probing.test.ts`. For each of the four org A roles, org B's id (not a member), a fresh unknown uuid, a malformed
id and an unknown sub-path give the **same status (404), the same body (`{"error":{"code":"not_found","requestId":...}}`), and the same headers**,
apart from `x-request-id`, `date` and `etag`. Header names on both sides: `connection, content-length, content-type, date, etag, x-request-id`;
`content-length` 61 on both. `etag` differs because Express derives it from a body that contains the request id; `x-request-id` differs by design.
The comparison is shown to be able to fail (a 404 versus a 200 differs; two 404s differ only in the masked fields). The same equality holds for every
generated org route, child routes included. Timing is **not** asserted.

## Path variants (owner addition 2)

`apps/api/test/integration/path-variants.test.ts`, observations in `m2b2-b-2-path-variants-and-hook-times.txt`. Express 5.3.0 matches
`/api/orgs/<id>/` (trailing slash) and `/API/ORGS/<id>` (upper-case fixed segments, ids untouched) to the same handlers as the canonical paths. For
every route and both variants: no session 401, a foreign org the same 404 as an org that exists nowhere (status, body, headers), an own org 200 with the
path org's id. Nothing in our code was changed to make this so; it is observed Express behaviour on this version. Upper-case **ids** and doubled
slashes were not tried.

## Hook durations (owner addition 3)

`openStack` and `openActors` record their time (`hook-time` lines). 46 records over two full runs of the API integration suite: the largest is
**1210 ms** (`openActors`, P-B3), against `hookTimeout` 120 000 ms. No hook timeout was added. Limit of the evidence: only the stack and actor setup is
timed; files that register users in their own `beforeAll` (for example N15 enumeration) add that on top, and it was not measured.

## Findings from the build (kept for honesty)

1. **A test could not catch a constant role.** Under sabotage S8 (the org route returns `role: 'owner'`) only N17 failed at first; N01 and N03 never
   read the role. N01's own-org control now checks `org.id` and `role`, and fails under S8 as well (`m2b2-b-2-sabotage.md`).
2. **Sabotage S2 broke actor setup in two files.** Without the user filter the membership row `withMember` picks depends on row order, so
   `createOrgWithOwner`-then-`project:create` in setup sometimes failed with "not permitted". N01 failed on its assertion; N03 failed on its assertion
   only on a rerun; N15 failed in setup both times. So S2 is an assertion-level proof for N01 and N03, not for N15.
3. **No separate integration red run.** The unit red run (19 failed on assertions, 225 passed) is the red evidence: `m2b2-b-2-red.txt`. The skeleton
   was replaced before the integration suites could run (Docker was unavailable then), and the behaviour they test (403 for the denied, 404 for the
   foreign) is already provided by the 2b-1 pipeline, so those suites could not have been red against the skeleton in any case. Their proof of bite is the
   sabotage table. The only integration run against a broken state is the sabotage runs.
4. **The first probe run was unusable** (`m2b2-b-2-probes-run.txt`, first block: no container runtime, "Tests no tests"). It is kept, not reused.
