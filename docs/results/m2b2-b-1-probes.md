# M2b-2b-1 probes and findings

Raw output: `m2b2-b-1-probes-run.txt` (P-B2, U6, P-B6), `m2b2-b-1-red.txt`, `m2b2-b-1-green.txt`. Nothing here is a number from memory.

## U6 (P-B1): shape of Express 5.3.0's router stack

Probe: `apps/api/test/unit/u6-express-stack.test.ts`, run before the enumerator was written. Observed:

| Question | Observation |
| --- | --- |
| Is `app.router.stack` reachable? | Yes. `app.router` is a **function** carrying properties (my first helper rejected it because it tested `typeof 'object'`; that was a probe bug, not an Express fact). |
| Layer fields | `handle, matchers, name, rawPath, route, slash` on every layer. |
| Does Express add layers of its own? | No: an app with five mounts has five layers. `app.use(express.json())` is one layer named `jsonParser`. |
| Does a Symbol tag survive? | For `app.use(fn)`: yes, `layer.handle === fn`. For a route layer: `layer.handle` is Express's own function (name `handle`); our handlers are in `route.stack[i].handle` and the tag survives there. |
| `app.all` | One route layer; `route.methods` lists all 35 methods of `http.METHODS`; `route.stack` repeats the handler chain **once per method** (2 handlers gave 70, the 3-handler auth mount gave 105). The enumerator therefore takes the distinct handlers by identity. |
| Nested router | One non-route layer named `router`, whose `handle` carries its own `stack` (`handleHasStack: true`). The layer has no `path` property; it has `rawPath` and `matchers`, but **their values were not recorded**, so how a mount prefix could be reconstructed was not investigated. N10 treats a nested router as a failure and does not recurse; that choice does not depend on this. |
| `createApp` order | Layers 1 to 3 are `app.use`; layer 4 is the `/api/auth/*splat` route with a 3-handler chain (105 / 35). |

## Order of the live stack, checked against `app.ts`, spec §5.1 and U6 (owner addition 1)

`app.ts` mounts: request id, client address, request log, **one** `app.all('/api/auth/*splat', allowlist, guard, handler)`, `express.json`,
the guard again, the registry, the 404, the error handler. The probe shows layer 4 is a route layer with three distinct handlers. So the CSRF guard
**does** cover `/api/auth/*` and runs before Better Auth, inside layer 4, not as a separate earlier layer. N10 asserts the exact order and the inner
chain `[authAllowlist, csrfGuard, authHandler]` by handler identity. Removing the guard from the chain (sabotage S14) fails N10 (3 tests) and the
**unchanged** M2a-3 N13 suite (7 of 12). The existing M2a-3 CSRF tests (`csrf-guard.test.ts` 33, `n13-csrf.test.ts` 12) pass unchanged.

## P-B2: does lint stop `withTenant` and raw mounting?

| | `import { withTenant }` | `app.get(...)` | `db.withTenant(...)` | `import('pg')` |
| --- | --- | --- | --- | --- |
| Before (unchanged config) | pass | pass | pass | not in this probe |
| After (N12 config) | 1:10 N12 error | 6:1 N12 error | 12:23 N12 error | 11:9 error from the **base** selector |

Before: one JSON lint of the probe file gave `messages: []`. After: 4 errors, from both `eslint` on the file and `pnpm --filter @driftguard/api lint`.
The probe file was deleted afterwards (`git status` clean of it). The `import('pg')` line is the guard for the flat-config trap: sabotage S11 (the N12
block written without the base selectors) leaves it unreported (3 messages instead of 4) and fails 3 N12 tests.

## P-B6: does `buildServices` connect at construction?

Both pools pointed at `127.0.0.1:9` (closed). After 300 ms: 0 pool-error lines, 0 log lines, and `close()` resolved. So N10 runs without Docker.
One observation on this version; it does not prove the pools can never connect eagerly.

## Findings from the red run and fixes (kept for honesty)

1. **A vacuous loop.** Against the fail-open skeleton the first N11 run **passed** its two 401 loops, because the skeleton enumerator found no routes and a
   loop over nothing asserts nothing; only the separate vacuity test failed. Each loop test now asserts a non-empty enumeration itself.
2. **`infra()` re-tag.** A shared test handler tagged `notAllowed` in one test and `notFound` in another made `Object.defineProperty` throw an obscure
   `Cannot redefine property`. `infra()` now allows the same name again and throws a clear error for a different name; tests use fresh handlers.
3. **`testConfig`** defaults `databaseUrl` to a closed-port placeholder instead of requiring it, so `production-safe.test.ts` stays untouched.

## Spec amendments proposed (NOT written; for approval)

- **A1 (§4.3, §4.1):** add `me:read` (self scope, no roles) so `GET /api/me` has a declared action; self-scoped actions are rows with no roles and are not accepted by `withMember`.
- **A2 (§4.1, N12, T12):** "no-restricted-imports" is not the mechanism. `withTenant` is a method of `Database`, so the gate is lint selectors on `.withTenant` and on raw mounting, plus the narrowed `ApiDatabase` type and the runtime-narrowed object, with N10 as the backstop for aliasing.
- **A6 (§9):** M2b-2 is delivered as 2a, 2b-1, 2b-2, 2b-3, 2c, with the tests split as in ADR 0017.
- **A7 (new; §8 N10, §4.1):** N10's allowlist is "an ordered list of tagged infra layers plus the one auth mount, whose inner chain is checked"; a nested router is a failure; M2 has no `public` route scope.

A4 (I5 and session sliding) waits for probe P-B3 in 2b-2. A5 (idempotency; malformed-JSON ordering) waits for P-B4 in 2b-3.
