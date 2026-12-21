# M2a-3 probes: apps/api skeleton on packages/auth

Raw output: `docs/results/m2a3-probes-run.txt` (one clean run, 26 lines, written by `recordProbe` through `PROBE_LOG`).
Gate output: `docs/results/m2a3-verify.txt`. Versions: Better Auth 1.7.31, Express 5.3.0, Pino 10.4.0, Node 26.
Reproduce the probe log (delete the file first, it appends):

```
PROBE_LOG=$PWD/docs/results/m2a3-probes-run.txt pnpm --filter @driftguard/auth test:integration
PROBE_LOG=$PWD/docs/results/m2a3-probes-run.txt pnpm --filter @driftguard/auth test:unit
PROBE_LOG=$PWD/docs/results/m2a3-probes-run.txt pnpm --filter @driftguard/api test:integration
```

## Summary of findings

| Item | Result | Spec statement affected |
| --- | --- | --- |
| Step 0 (layer 1 alone) | **Contradicts** the §5.2 layer-1 row in part | §5.2 layer 1, T8, N13 reasoning |
| NODE_ENV=test disables layer 1 | New finding; one change in `packages/auth/src/options.ts` | none stated |
| Client content type | Stock client sends JSON on all four empty or small POSTs | §5.2 "Open for M2a-3" |
| U2 | Confirmed, with one nuance | §0 U2, T10, N15 |
| U3 | Hooks cover success paths only; Express wrapper is the design | §0 U3, §7 |
| U5 | Custom rules replace the built-in ones | §5.3 |
| N18 | Confirmed, and Better Auth does resolve dot segments | §5.1 |
| Migration 0007 grants | No `42501` seen in any flow | none |

## Step 0: what Better Auth's own origin check does (lines 1–2 of the run log)

Method: call `auth.handler` directly, so our guard is bypassed, with a fresh client-IP header per request (the limiter
otherwise contaminates the result), with `disableOriginCheck: false` set (see the next section). No `Cookie` header.

| Request headers | sign-in | sign-up | sign-out | send-verification-email |
| --- | --- | --- | --- | --- |
| cross-site `Origin` | 403 | 403 | 200 | 200 |
| cross-site `Referer` | 403 | 403 | 200 | 200 |
| `Sec-Fetch-Site: cross-site`, mode cors (no Origin) | 403 | 403 | 200 | 200 |
| `Sec-Fetch-Site: cross-site`, mode navigate (no Origin) | 403 | 403 | 200 | 200 |
| trusted `Origin` (control) | 401 | 200 | 200 | 200 |
| none of Origin, Referer, Sec-Fetch (curl-like) | 401 | 200 | 200 | 200 |
| **with a `Cookie`** and cross-site `Origin` | 403 | 403 | 403 | 403 |

Reading:
- §5.2 says layer 1 "runs only when the request carries a `Cookie` header". **That is not what 1.7.31 does.** Without a
  cookie it still refuses cross-site sign-in and sign-up when Origin, Referer or Sec-Fetch-* is present.
- It does **not** check sign-out or send-verification-email without a cookie, and it checks nothing on a header-less
  request. A browser always sends Origin on a cross-site POST, so for browsers layer 1 already covers login CSRF on the
  two sign-in/up routes. Non-browser clients are covered only by our layer 2.
- Our guard stays regardless (instruction). It is the only barrier for sign-out and send-verification-email cookie-less,
  for header-less clients, and for the JSON requirement. Without our guard a header-less sign-in returned 200 and
  created a session (sabotage run 4 below).

## NODE_ENV=test silently disables Better Auth's layer 1

Better Auth sets `skipOriginCheck` to true when `NODE_ENV=test` (`create-context.mjs:212`), which also skips its CSRF
check. The first Step 0 run therefore showed 200 for everything, including cross-site requests with a cookie. That run
was invalid and was deleted from the log. Fix: `advanced.disableOriginCheck: false` in `buildAuthOptions`
(`packages/auth/src/options.ts`, 3 lines with a comment). It is the only `packages/auth/src` change in M2a-3. Without
it, every test in this repository would have exercised Better Auth with layer 1 off.

## Client content type (lines 16–18)

The real `better-auth/client`, with a capturing `customFetchImpl` (no server):

| Call | Content-Type | Body |
| --- | --- | --- |
| sign-out | `application/json` | `{}` |
| send-verification-email | `application/json` | `{"email":…}` |
| sign-in, sign-up | `application/json` | JSON |

Requiring `application/json` on every non-safe request does not break the stock client, including the empty-body POST.
Better Auth's server side accepts a bodiless POST with no content type, and answers 415 for a body with a wrong one
(seen as 415 on `text/plain` once our guard was removed).

## U2: enumeration surface (lines 23–26)

- Sign-in with an unknown e-mail, a wrong password on a verified user and a wrong password on an unverified user:
  identical 401 and body `{"message":"Invalid email or password","code":"INVALID_EMAIL_OR_PASSWORD"}`.
- Correct password on an unverified account: **403 `EMAIL_NOT_VERIFIED`**; verified: 200. This distinguishes only for
  someone who already holds the password, which the spec treats as acceptable. Recorded so the wording says so.
- Sign-up for a new and an existing address: both 200 with the same body shape (keys and types).
- send-verification-email for an unknown, an unverified and a verified address: all 200 `{"status":true}`; each took
  about 508 ms (the constant-time floor in the source). Times are recorded as data only; no test asserts on timing.

## U3: database hooks as a log source (line 5)

Run through `auth.api` on a throwaway instance with `databaseHooks` that sleep 100 ms:

| Flow | Hooks fired | Finished before the response |
| --- | --- | --- |
| sign-up | user.create, account.create | yes |
| verify-email | user.update | yes |
| sign-in | session.create | yes |
| sign-in, wrong password | none | n/a (401) |
| get-session, sign-out | none | n/a |

Hooks can add a `userId` on success only. Failed sign-ins, the security-relevant ones, fire nothing. The Express event
wrapper (method, path, status → `auth.*` event) is therefore needed anyway and is the shipped design (spec §7 fallback).

## U5: custom rules versus built-in rules (lines 20–22)

From one source address, shipping `customRules` (5 per 600 s):

| Endpoint | Status sequence | X-Retry-After | Built-in would have been |
| --- | --- | --- | --- |
| sign-up | 200 ×5, then 429 | 600 | 3 per 10 s (4th would be 429) |
| send-verification-email | 200 ×5, then 429 | 600 | 3 per 60 s |
| sign-in (control, no custom rule) | 401 ×3, then 429 | 10 | 3 per 10 s |

Confirmed: the custom rule replaces the built-in one (4th and 5th sign-up pass, the 6th is 429 with 600). The sign-in
row is the N16 control and matches "3 per 10 s".

## Sabotage controls (each change reverted; `grep SABOTAGE apps/` returns nothing)

These were run by hand and their raw output was not saved to a file; the counts below are from the terminal.

| # | Sabotage | Test | Result |
| --- | --- | --- | --- |
| 1 | `client-ip.ts` trusts the inbound `x-driftguard-client-ip` | N26 | 4 of 5 fail (the 5th is a control). The limiter is bypassed by rotating values. |
| 2 | allowlist never refuses | N18 | 4 of 7 fail. `POST /api/auth/./sign-up/email` reached Better Auth and answered 400: **Better Auth resolves dot segments**, so a raw-path allowlist is necessary. `POST /get-session` answered 405, `GET /ok` 200. |
| 3a | request logger also logs the raw URL (with the verification token) and `req.body` | N19 | **7 of 7 pass.** Not a valid break: `req.body` is undefined on `/api/auth/*`, and the scrub layer rewrote the token. Recorded so nobody reads it as N19 proving anything for this case. |
| 3b | 3a, but logging the Cookie and Authorization headers under keys Pino does not redact | N19 | 1 of 7 fails (only the literal `session_token=` name). The scrub layer rewrote the cookie value, the `dgt_` token and the e-mail. |
| 3c | 3b plus the scrub layer turned into an identity function | N19 | 5 of 7 fail: password, e-mail, cookie, JWT, redaction control. Pino's key-based redaction still censored `cookie`, `password`, `authorization` in the control line. |
| 4 | CSRF guard removed from `/api/auth/*` | N13 | 7 of 12 fail. Header-less sign-in: 200 with a session; cookie-less cross-site send-verification-email and sign-out: 200; `text/plain`: 415 not 403; cross-origin sign-in and sign-out: still 403, from Better Auth's own layer 1. |

Reading of 3a to 3c: logging is protected by two independent layers (key-based redaction, value scrubbing), and N19
fails only when both are defeated. That is intended defence in depth, but it means a single-layer regression is
caught only by the weaker assertions (3b). The `req.body` half of the plan's "log a request body" control could not be
made to bite, because our request logger runs before `express.json` for auth routes.

## Migration 0007 (column grants)

No flow exercised in M2a-3 (sign-up, verify-email, sign-in, failed sign-in, get-session, sign-out,
send-verification-email) produced a 500, a Better Auth error line or `42501`. N19 asserts this on the captured logs. No
widening is proposed. Not covered: password reset, change e-mail and other endpoints outside the allowlist (they are
not exposed).

## Not established

- Timing equality for N15 is not asserted (by design); U2 times above are single samples.
- The `NODE_ENV=production` variant of N23 relies on `vi.stubEnv`; the production cookie attributes were also tested
  with an https base URL and `production: true`.
- IP addresses are written to request log lines (personal data). Retention is not decided.
- The listen address is 127.0.0.1 until the deployment milestone; trust-proxy behaviour was tested with
  `TRUST_PROXY_HOPS=0` and `1` only.
