# M2b-2b-3b notes: HTTP hardening suites

Branch `feat/m2b2b3b-http-hardening-suites`, uncommitted. Decisions: ADR 0017 items 28-31 (and one line in ADR 0016 item 10). Raw outputs: the other
`m2b2-b-3b-*.txt` files. Every number below is copied from one of them (derived ones are labelled). Production code changed in one place: `RouteDef.body`
in `define-route.ts` (the declared schema, so a test can walk it).

## 1. Measurements (before / after)

| Measure                                          | Before (HEAD, measured)                          | After                                                                           |
| ------------------------------------------------ | ------------------------------------------------ | ------------------------------------------------------------------------------- |
| api unit                                         | 18 files, 324 tests (`-baseline-unit.txt`)       | 20 files, 367 tests (`-green-unit.txt`, `-verify-default.txt`): +43             |
| api integration                                  | **16 files, 91 tests, measured** (`-baseline-api-integration.txt`; 3a had derived 91) | 19 files, 113 tests (`-green-integration.txt`, `-verify-api-integration.txt`): +22 |
| db integration                                   | 34 files, 604 tests (`-baseline-db-integration.txt`) | 34 files, 604 tests (`-verify-db-integration.txt`)                          |
| full `pnpm test --force` (default concurrency)   | not run at HEAD                                  | 11 of 11 tasks successful (`-verify-default.txt`; core 152, db unit 192, auth 25 unit / 20 integration, stats 148) |
| lint, typecheck, build                           |                                                  | 8/8, 8/8, 5/5 tasks successful                                                  |
| format:check                                     |                                                  | only `PROJECT_PLAN.md` fails (known, protected file)                            |

New unit tests, 43: `body-strictness` 31, `csrf-generated` 10, N10 additions 2. New integration tests, 22: `csrf-generated` 7, `n19-org-create-logs` 5, `p-b4-malformed-body` 10.
The auth package's own counts at HEAD were not measured before the change (it is untouched); only the after figure exists.

The first lint run had five errors in the new test code (`-verify-lint-run1-errors.txt`: four `no-confusing-void-expression` in the walker, one non-null
assertion style); fixed, and the rerun is `-verify-lint.txt`.

## 2. Red and green

Production behaviour already existed, so the red run uses **skeleton helpers that compile and assert nothing**: `crossSiteViolations` sends nothing and
returns `[]`, `openNodes` returns `[]`, the body-logging probe route answers without logging. The variant table, the target generator, the exception-list
logic and the exception rules were real from the start.

- Unit (`-red-unit.txt`): 24 failed, 343 passed (367). All 24 are assertion failures (`expected [] to deeply equal [ '#' ]`, `expected 0 to be greater than 0`,
  `expected +0 to be 130`).
- Integration (`-red-integration.txt`): 5 failed, 108 passed (113). Three are skeleton effects (CSRF suite sent 0 of 130 rows; the N19 positive control found
  no canary, twice). **Two were my own wrong prediction, not a skeleton effect:** I expected `charset=utf-16` to give 415 and body-parser answered 400
  (it only checks that a charset starts with `utf-`; utf-16 then fails to decode). I corrected the test, not the code: that row now allows 400 or 415, and a
  second row uses a non-`utf-` charset (the canary) that does give 415. P-B4 therefore has 16 rows, not 15.
- Green: unit 20 files / 367 tests and integration 19 files / 113 tests on the first run after the helpers were filled in.
- **19 of the 43 new unit tests were already green on the skeleton**, and 17 of the 22 new integration tests. Why: the generator and variant tests are pure data (6);
  the walker's strict cases expect `[]` (4); the generated pass over the registry expects `[]` (3, and its non-vacuity test reads `checked`, which
  is computed outside the walker); the stale-exception and GET-skip tests use the real exception logic (2); the method-coverage tests exercise the existing
  production guard (2); the two N10 additions hold because production contains no probe (the seam canary is green because the skeleton probe still mounts a
  route). The P-B4 tests other than the two charset ones, and the N13 observation tests, characterise existing code. These are not evidence of enforcement; the
  sabotages in section 4 and the negative controls are.

## 3. P-B4: current behaviour, decision pending (A5/A13)

Rows are in `-probes-run.txt` (`P-B4.<row>.<anon|authed>`, exact status and body). Stack order for `POST /api/orgs`: `express.json` (layer 5, limit 100 kB,
parses `application/json` only; other types are skipped untouched) then the CSRF guard (layer 6) then authentication then verified email, the limiter, the strict parse.
Better Auth's own endpoints are mounted before layer 5 and read their own body, so they are not covered by these rows.

| Row                                  | anonymous                          | signed in (verified)               | answered by                                                        |
| ------------------------------------ | ---------------------------------- | ---------------------------------- | ------------------------------------------------------------------ |
| malformed JSON                       | 400 `bad_request`                  | 400 `bad_request`                  | parser (layer 5)                                                   |
| empty body                           | 401 `unauthenticated`              | 400 `invalid_body`                 | pipeline: authentication first, then the strict parse              |
| top-level `null`                     | 400 `bad_request`                  | 400 `bad_request`                  | parser (strict mode accepts objects and arrays only)               |
| top-level array `[]`                 | 401 `unauthenticated`              | 400 `invalid_body`                 | pipeline                                                           |
| top-level string                     | 400 `bad_request`                  | 400 `bad_request`                  | parser                                                             |
| oversize (over 100 kB)               | 413 `payload_too_large`            | 413 `payload_too_large`            | parser                                                             |
| `text/plain`                         | 403 `csrf_rejected`                | 403 `csrf_rejected`                | parser skips it, guard refuses                                     |
| `application/x-www-form-urlencoded`  | 403 `csrf_rejected`                | 403 `csrf_rejected`                | parser skips it, guard refuses                                     |
| `charset=utf-16` JSON                | 400 `bad_request`                  | 400 `bad_request`                  | parser (accepted by its `utf-` prefix check, then fails to decode) |
| `charset=<canary>` JSON              | 415 `unsupported_media_type`       | 415 `unsupported_media_type`       | parser (its own message quotes the charset; the response does not) |
| `__proto__` and `constructor` keys   | 401 `unauthenticated`              | 400 `invalid_body`                 | pipeline (strict parse rejects the keys)                           |
| cross-site, valid JSON               | 403 `csrf_rejected`                | 403 `csrf_rejected`                | guard                                                              |
| cross-site, `text/plain`             | 403 `csrf_rejected`                | 403 `csrf_rejected`                | guard                                                              |
| cross-site, form-urlencoded          | 403 `csrf_rejected`                | 403 `csrf_rejected`                | guard                                                              |
| **cross-site, malformed JSON**       | **400 `bad_request`**              | **400 `bad_request`**              | **parser first, not the guard**                                    |
| **cross-site, oversize**             | **413 `payload_too_large`**        | **413 `payload_too_large`**        | **parser first, not the guard**                                    |

Every answer is the fixed envelope byte for byte (`{"error":{"code","requestId"}}`, request id equal to the `x-request-id` header): no parser message, no input byte in
a body, a header or a log line. `Object.prototype` is unchanged after the `__proto__` / `constructor` row (the server runs in the test process). Only the three rows that reach
the pipeline (empty body, `[]`, `__proto__`) spend a limiter attempt of the signed-in caller: afterwards exactly 2 of the 5 creations were left (201, 201, 429).
The bold rows are the finding: a cross-site request whose body the parser refuses is answered 400 or 413, not 403. It writes nothing and is not charged, so no harm was
found, but the ordering is not what spec §4.1 and §5.2 read like. **Not decided here.**

## 4. Sabotage (one change each; file copied to the scratchpad first, restored with `cp`, `cmp` printed nothing each time; `git status` afterwards shows only the intended files)

| #   | Change                                                                                                                                              | File                                  | Failed on an assertion (first lines of the run)                                                                                                                                                                                                              | Evidence                              |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| S1  | remove the CSRF guard (one shared constant becomes a pass-through carrying the same `csrfGuard` tag, so N10 stays green and the new suite has to catch it) | `apps/api/src/app.ts`                 | unit 13 failed: csrf-generated `expected [ …(130) ] to deeply equal []`, method row `POST cross-site: expected 401 to be 403`, csrf-guard 11. Integration 16 failed: csrf-generated 4 (`cross-site attempt 1 (cross-origin Origin): expected 201 to be 403`, `expected 401 to be 403`, `expected [ …(130) ] to deeply equal []`), N13 7, P-B4 5 | `-sabotage-s1-unit`, `-integration`   |
| S2  | move the guard after authentication: non-safe requests are authenticated first (401 without a principal), then guarded                              | same                                  | unit 10 failed: csrf-generated `expected [ …(26) ] to deeply equal []`, `POST cross-site: expected 401 to be 403`, csrf-guard 6, 2 others. Integration 7 failed: csrf-generated 3 (`expected [ …(13) ] to deeply equal []`, `expected 401 to be 403`), P-B4 2 (`text-plain (anon): expected [ 401, 'unauthenticated' ] to deeply equal [ 403, 'csrf_rejected' ]`), N19 positive control 2 (the test-only route answered `expected 401 to be 200`: a side effect) | `-sabotage-s2-*`                      |
| S3  | the request logger adds `body: req.body` to its line                                                                                                | `apps/api/src/http/request-logger.ts` | integration 2 failed: n19-org-create `canary-n19-<hex>-ok-s: expected '{"level":30,…' not to contain '…'`; P-B4 `expected '…' not to contain 'canary-p4-<hex>'`. Unit 1 (logger key list)                                                                  | `-sabotage-s3-*`                      |
| S4a | org-create's schema gets an optional nested `z.object({ y })`; the top level stays strict, so `defineRoute` accepts it                              | `apps/api/src/routes/org-create.ts`   | unit 1 failed: `expected [ Array(1) ] to deeply equal []`, the array being `POST /api/orgs #/properties/x: an object that strips unknown keys (not a strict object)`. Integration: 113 passed (nothing else notices, as expected)                                  | `-sabotage-s4a-*`                     |
| S4b | org-create's schema becomes a top-level `z.object`. **Not an assertion failure**                                                                    | same                                  | unit: 8 suites fail at import, 170 tests pass; integration: 19 suites fail, no tests run. All `Error: defineRoute POST /api/orgs: the body schema must be a strict object` (the 2b-1 definition rule fires at import)                                         | `-sabotage-s4b-*`                     |
| S5  | the error handler adds `message: err.message` to the response                                                                                       | `apps/api/src/http/errors.ts`         | integration 2 failed: P-B4 `malformed-json (anon): expected '{"error":{"code":"bad_request","reque…' to be '…'` (and for the signed-in caller). Unit 4: `expected [ 'code', 'message', 'requestId' ] to deeply equal [ 'code', 'requestId' ]` and two route-pipeline sentinel checks | `-sabotage-s5-*`                      |
| S6  | weaken the Content-Type check so any present type passes (only a missing header is refused)                                                         | `apps/api/src/http/csrf-guard.ts`     | unit 10 failed: csrf-generated `expected [ …(30) ] to deeply equal []`, the 30 being the `text/plain`, urlencoded and multipart rows (10 each in the output: 5 targets x 2 callers), csrf-guard 9. Integration 6 failed: csrf-generated 2, P-B4 4. **The no-Content-Type row stays green** (0 in the output), as stated up front | `-sabotage-s6-*`                      |
| S7  | origin matching becomes `startsWith`                                                                                                                | same                                  | unit 3 failed: csrf-generated (`expected [ … ] to deeply equal []`), csrf-guard `trusted host as a prefix` and `trusted Origin with trailing slash`. Integration 3 failed, all in csrf-generated (including the limiter test). **Only the prefix-host and userinfo near-miss rows fail (10 each); other-port and other-scheme stay green (0)**, because those origins do not start with the trusted string, as stated up front | `-sabotage-s7-*`                      |

Notes. S2 leaves the authenticated rows, the limiter-charge test and the Better Auth rows green by construction (the guard is still before the limiter, and the auth mount's
chain is unchanged); only the unauthenticated 403-before-401 assertions catch it. S6's "never charged" test uses the first eight variants, none of which is a content-type
variant, so it stays green there. The trailing-slash origin is not in the generated variant table (the existing unit test covers it and failed under S7); adding it is cheap.

## 5. Where the spec is silent or disagrees with the code

1. **Authentication versus the CSRF guard (contradiction).** Spec §4.1 lists "1. Authenticate (401), 2. CSRF guard (403)". The code, ADR 0017 item 9 and N10 run the guard
   first, so a cross-site write with no session is 403. **The tests pin 403 before authentication** (the owner's instruction), because a cross-site caller should learn nothing about session
   validity, a refusal before authentication costs no session lookup, and it keeps the limiter uncharged. N13 says only "403 and no write".
2. **"P-B4" is not defined in `docs/M2_SPEC.md`** (no match); it exists in `m2b2-b-1-probes.md` and ADR 0017. The scope came from the slice brief.
3. **"Layers 5 and 6"** in the brief are the stack positions of ADR 0017 item 9 (`express.json`, the guard), not the layer numbers of spec §5.2 (whose layer 2 is our guard).
4. **Cross-site** per spec §5.2: `Origin` in `trustedOrigins`, or absent with `Sec-Fetch-Site: same-origin`, plus `application/json`. N13 names cross-origin `Origin`, no `Origin`
   with cross-site, `text/plain`, forms, and a cookie-less cross-site sign-in. Silent on: `Origin: null`, `same-site`, a header-less client, multipart, a missing Content-Type,
   near-miss origins, and a trusted `Origin` with `Sec-Fetch-Site: cross-site` (the code lets it through; recorded, `N13.observe-trusted-origin-cross-site`, status 401 for an anonymous call,
   i.e. the guard passed it). The first five are asserted as refused; the last is an observation.
5. **N19** names passwords, cookies, verification tokens and `dgt_` strings, not request-body fields. The create-org canary extends it.
6. **Scrubber trap:** `scrub()` rewrites strings of 32 or more url-safe characters; a canary that long would be hidden from the positive control. The canary is 29 characters at most.

## 6. Spec amendments, proposed only (`docs/M2_SPEC.md` is not edited)

A1-A12 are as in `m2b2-b-3a-notes.md`. New:

**A5 (text proposed; the topic was named earlier, never written).** "Idempotency keys for `POST /api/orgs` and `POST /api/orgs/:orgId/projects` are deferred to M3 (ADR 0017).
Request-body parsing (JSON, limit 100 kB, `application/json` only) runs before the CSRF guard and before authentication. A body the parser refuses is answered 400 `bad_request` or 413
`payload_too_large` or 415 `unsupported_media_type` with the fixed envelope, whatever the caller's origin or session, writes nothing and is never charged. *[Current behaviour, decision pending: either keep
this, or move the parser after the guard so that every cross-site non-safe request is 403.]*"

**A13 (§4.1, §5.2, N13).** "§4.1 steps 1 and 2 become: '1. CSRF guard on non-safe methods, evaluated before and independently of the session: 403. 2. Authenticate: 401.' A cross-site request never reaches
authentication, the limiter or the handler. §5.2 layer 2 states the refused forms: an `Origin` that is not exactly a trusted origin (including `null`, another host, port or scheme, a host that has a
trusted origin as a prefix, and a userinfo form), no `Origin` without `Sec-Fetch-Site: same-origin`, and a Content-Type other than `application/json` (`text/plain`, urlencoded, multipart, absent).
*[Open for the owner: a trusted `Origin` with `Sec-Fetch-Site: cross-site` is currently allowed.]* N13 gains: 'generated over every non-GET route and every exposed non-GET Better Auth endpoint, with and
without a session; the response is the fixed 403, nothing is written and no limiter is charged.'"

**A14 (N19).** "N19 also covers a canary secret in the request body of `POST /api/orgs` for a 201, a 400, a 409 and a 429: it appears in no log line. A positive control (a test-only route that logs its body) shows the
same capture can contain it, and the canary is chosen so that neither value scrubbing nor key redaction can hide it."

**A15 (§4.1 step 5, T12, N08).** "'Strict' means every object at every nesting level (properties, array and tuple items, union and intersection branches, map values) rejects unknown keys. A schema node that accepts open
keys (a record, an unknown or any value) is admitted only by a listed exception with a reason. Enforced by a generated test over every non-GET route; `defineRoute` itself checks the top level only."

**A6 (extend, 3b part).** 2b-3b: generated CSRF suite, N19 create-org, P-B4, nested-key strictness tripwire (delivered); 2c: PATCH org, projects, member routes, audit migration.

## 7. Not established

The parser versus guard order is recorded, not decided; Better Auth's own endpoints were not given malformed bodies; the generated CSRF rows are raw HTTP requests with hand-set
headers (no browser); PUT cannot be a registry route (`HttpMethod` has none) and is shown with a raw test-only route only; the tripwire is a test and depends on Zod 4.6.7's `toJSONSchema` input
output (P-B7), a schema outside `ROUTES` and the probe routes is not walked, and `defineRoute` still checks only the top level; the S2 sabotage leaves four of the new suite's checks green by construction;
the oversize case was sent with the node client and answered 413 (no connection reset was seen in this run, which does not prove none can occur); timing and cross-instance limiter state are as in the
3a list. Nothing was committed or pushed.

## 8. Belongs to 2c or the spec pass (found, not built)

PATCH org, projects (nested and `gatePolicy` bodies will meet the tripwire at once), member management, N07, N24, E1, audit migration 0011, the N17 body variant. M3 case schemas carry
`params: z.record(...)`: that route needs an `OPEN_KEY_EXCEPTIONS` entry with a reason. Optional: promote the deep strictness check into `defineRoute`; add the trailing-slash origin to
the variant table; probe malformed bodies on the Better Auth endpoints.
