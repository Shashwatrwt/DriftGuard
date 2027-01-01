# M3b-1 predictions (written BEFORE each run; observed values are appended in later sections, wrong ones included)

Branch `feat/m3b1-provider-record-replay`. Plan: the approved plan file (revision 2). Nothing here is a result until an observed value is appended.

## 1. Baselines (before any edit other than this file and the debug-grep baseline)

Prediction: every count equals the latest recorded count. A different count means a flake or drift, so the run is repeated once and both runs are kept.

| Suite                         | Predicted                        | Source of the prediction                                                                 | Confidence                                                         |
| ----------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| core unit                     | 334 passed, 11 files             | `m2c3-gate-core-unit.txt`                                                                | high                                                               |
| db unit                       | 208 passed, 10 files             | `m2c3-gate-db-unit.txt`                                                                  | high                                                               |
| auth unit                     | 25 passed, 5 files               | `m2c3-gate-auth-unit.txt`                                                                | high                                                               |
| auth integration              | 20 passed, 8 files               | `m2c3-gate-auth-integration.txt`                                                         | high                                                               |
| db integration                | 890 passed + 1 skipped, 44 files | `m2c3-gate-db-integration.txt`                                                           | high                                                               |
| api integration               | 209 passed, 28 files             | `m2-spec-pass2-verbose-api-integration.txt`                                              | medium (the latest file is a verbose run of the spec-pass branch)  |
| api unit                      | 495 passed, 25 files             | `m2c3-green-api-unit.txt`                                                                | medium (no `m2c3-gate-api-unit.txt` exists; this is the green run) |
| stats unit                    | 127 passed, 9 files              | `stats-verify.txt`                                                                       | LOW (predates later stats work; the package also has sim tests)    |
| format:check, lint, typecheck | pass                             | M2c-3 gates                                                                              | high                                                               |
| debug grep                    | 0 hits                           | `m3b1-debug-grep-baseline.txt` (already taken: 0 hits, prediction right by construction) | n/a                                                                |

For api unit and stats unit a different count is recorded and rerun once; it is not treated as a defect.

Wall times are not predicted; they are recorded as the reference.

### 1.1 Observed (taken on the unmodified tree, branch feat/m3b1-provider-record-replay)

| Suite                             | Observed                                                                                                                                                                                                                         | Evidence                                            | Prediction                                                                                                                                  |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| core unit                         | 334 passed, 11 files                                                                                                                                                                                                             | `m3b1-baseline-core-unit.txt`                       | right                                                                                                                                       |
| db unit                           | 208 passed, 10 files                                                                                                                                                                                                             | `m3b1-baseline-db-unit.txt`                         | right                                                                                                                                       |
| auth unit                         | 25 passed, 5 files                                                                                                                                                                                                               | `m3b1-baseline-auth-unit.txt`                       | right                                                                                                                                       |
| api unit                          | 495 passed, 25 files                                                                                                                                                                                                             | `m3b1-baseline-api-unit.txt`                        | right                                                                                                                                       |
| stats unit                        | **148 passed, 12 files**                                                                                                                                                                                                         | `m3b1-baseline-stats-unit.txt`                      | **wrong** (predicted 127/9, flagged LOW confidence: `stats-verify.txt` predates later stats work and the sim tests). 148/12 is the baseline |
| lint (8 tasks)                    | 8 successful                                                                                                                                                                                                                     | `m3b1-baseline-lint.txt`                            | right                                                                                                                                       |
| typecheck (8 tasks)               | 8 successful                                                                                                                                                                                                                     | `m3b1-baseline-typecheck.txt`                       | right                                                                                                                                       |
| format:check                      | **FAILED**: `PROJECT_PLAN.md` is not Prettier-formatted                                                                                                                                                                          | `m3b1-baseline-format-FAILED-PROJECT_PLAN.txt`      | **wrong** (predicted pass)                                                                                                                  |
| db integration                    | **FAILED, not run**: Docker Desktop is not running (`failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine`; Testcontainers: "Could not find a working container runtime strategy"), 0 tests executed | `m3b1-baseline-db-integration-FAILED-no-docker.txt` | **wrong** (predicted 890 + 1 skipped / 44)                                                                                                  |
| api integration, auth integration | **NOT RUN**: same Docker dependency, would fail identically                                                                                                                                                                      | none                                                | not measured                                                                                                                                |
| debug grep                        | 0 hits                                                                                                                                                                                                                           | `m3b1-debug-grep-baseline.txt`                      | right                                                                                                                                       |

Findings, not fixed here:

- **`format:check` baseline failure is in `PROJECT_PLAN.md`**, a file I may not edit (CLAUDE.md rule). The last lines (the "Ultracode" paragraph) were added after M2c-3's clean gate. The slice cannot make `pnpm format:check` green by itself; the owner must run Prettier on that file, or accept the failure. Every other file is clean (only one file is named in the output). My own new files must pass `prettier --check` individually.
- **Integration baselines are missing because Docker is down.** This slice touches only `packages/providers`, `pnpm-lock.yaml` and `docs/`, and none of the integration suites import `providers`, so the risk of an interaction is low, but the baseline was **not** taken before the changes. Plan: the owner starts Docker Desktop, the three integration suites are run at the checkpoint or at the final verify, and the report says they were measured after the changes (with `git diff --stat` showing no db/api/auth source changed). A predicted count for that run is unchanged: db 890 + 1 skipped / 44, api 209 / 28, auth 20 / 8.

## 2. Install (after the scaffold, commit 2)

Prediction: `pnpm install --offline` succeeds with no network, and `git diff --stat pnpm-lock.yaml` shows only a new `packages/providers` importer block (about 35-45 added lines, nothing removed, no new `/<name>@<version>` package entry). `pino@10.4.0` is already resolved for `apps/api`. **If any package not already in the lockfile resolves, I stop and ask** (owner rule).

## 3. Lint gate proof (commit 2)

Prediction: a `packages/providers/src/_probe.ts` containing `fetch()`, `import 'node:https'`, `Math.random()`, `import '@driftguard/db'` and an unawaited promise makes `pnpm --filter @driftguard/providers lint` fail with five distinct rule hits; after deleting it lint passes. The `@driftguard/db` hit may also surface as an unresolved import through the typed-lint rules; that is a second message, not a missing rule.

## 4. Red/green runs per commit (commits 3-6)

Default: RED = every behavioural test fails with `not implemented`; GREEN = all pass. Exceptions are the tests marked in plan section 10. Exact counts are written here before each run (sections appended below).

### 2.1 Observed: install, lockfile, lint gate proof (commit 2)

- Install: `pnpm install --offline` succeeded ("Already up to date" is pnpm's wording; the lockfile and `packages/providers/node_modules` were updated). `m3b1-lockfile.txt`: **34 lines added, 0 removed**, a `packages/providers` importer block only; every version already in the lockfile (pino 10.4.0, zod 4.6.7, vitest 5.1.2, ...). No new package resolved. Prediction "35-45 lines" was slightly high (34): **off by one line, the substance is right**.
- Lint probe (`m3b1-lint-probe-red.txt`): the five forbidden constructs each fired their rule (`node:https` and `@driftguard/db` by `no-restricted-imports`, `Math.random` by `no-restricted-properties`, `fetch` by `no-restricted-globals`, the unawaited promise by `no-floating-promises`), plus the predicted second message for the unresolvable `@driftguard/db` (`no-unsafe-assignment`). **Prediction right.** The same run also caught a real style error in my own scaffold test (`dot-notation`), fixed before the green run (`m3b1-lint-probe-green.txt`, clean; probe deleted).
- Scaffold tests: 4 passed, 1 file (`m3b1-scaffold-unit.txt`).

### 2.2 Commit 3 RED (stubs throw; `errors.test.ts`, `request.test.ts`, `response.test.ts`, plus the 4 scaffold tests), predicted before the run

Counts (by hand from the test files): errors 27, request 42, response 21, package-shape 4: **94 tests, 4 files**.

Prediction: **8 pass, 86 fail.** The 8 that pass at red are the ones that cannot reach a stub:

- E1 totality (oracle list versus `PROVIDER_ERROR_KINDS`, a constant) - 1
- E2 type-level (`expectTypeOf`, no runtime) - 1
- the two `keyof` type tests (request, response) - 2
- the four package-shape tests - 4

Every other test fails, with `not implemented (...)` or (for the `toThrow(RangeError)` and `toBeInstanceOf` assertions) an assertion failure caused by the stub throwing a plain `Error`. Typecheck and lint pass at red (already run: clean).

### 2.2.1 Observed (commit 3 red), `m3b1-c3-red-unit.txt`

**86 failed, 8 passed, 94 tests, 4 files: prediction exactly right** (counts). The identity of the 8 passers was checked by grep (E1 totality, E2, the two `keyof` tests are not among the 86 FAIL headers; the 4 package-shape tests are the passed file). Every failure traces to the stub: `not implemented (...)`, or an assertion (`instanceof RangeError`, `instanceof RequestValidationError`, `not.toThrow`) that failed because the stub throws a plain `Error`; no import, compile or type error. Note: vitest prints repeated identical errors once, so a grep for the message counts fewer than 86 lines; the `FAIL` header count (86) is the reliable figure. First lint run on the red stubs FAILED (`m3b1-c3-red-lint-FAILED-run1-void-and-deprecated-safe.txt`: the `void x` idiom is flagged by `no-meaningless-void-operator`, and zod 4 marks `.int().safe()` deprecated because `.int()` is already safe); fixed and rerun clean.

### 2.3 Commit 3 GREEN (real `errors.ts`, `issues.ts`, `parseProviderRequest`, `parseProviderResponse`), predicted before the run

Prediction: **94 passed, 0 failed, 4 files**; typecheck and lint clean. Confidence: medium-high. Where I could be wrong (the points that rest on library behaviour I have not run):

- (a) a **missing** `arguments` / `content` key on a `boundedJsonSchema` field (a `z.unknown().superRefine`): I expect zod 4 to still run the refinement on `undefined` and reject it. If it is treated as optional, the tests "tool_call without arguments" (request) and "tool call without arguments" (response) fail.
- (b) discriminated unions with `strictObject` members and an invalid discriminator: I expect an `invalid_union` issue, not an exception.
- (c) `z.number()` rejecting `NaN` / `Infinity` and `.int()` rejecting `2 ** 60`.

If any of these fails, the failure is a finding about my reading of zod 4 and I fix the schema, not the test.

One correction made BEFORE the red run (a test that would have passed vacuously): the "validation error never echoes the offending value" test originally only checked the message; with a stub that throws any error it would have passed at red. It now also requires `RangeError`.

### 2.3.1 Observed (commit 3 green), `m3b1-c3-green-unit.txt`, `m3b1-c3-green-lint.txt`, `m3b1-c3-green-typecheck.txt`

**94 passed, 0 failed, 4 files: prediction right**, including the three library-behaviour points (a) a missing key on a `boundedJsonSchema` field is rejected, (b) invalid discriminators give an issue and not an exception, (c) `z.number()` rejects NaN/Infinity and `.int()` rejects 2**60. Lint and typecheck clean.

### 2.4 Commit 4 RED (`request-hash.ts` stub; `request-hash.test.ts` 40 tests), predicted before the run

Counts (by hand): H1 5, H2 2, H3 1, H4 2, H5 5, H6 13, H7 4, H8 1, H10 7 = **40 tests**. Whole package: 94 + 40 = **134 tests, 5 files**.

Prediction: **96 passed, 38 failed** (the 94 earlier tests still pass; of the 40 new ones only 2 pass at red):

- H1 "the fixtures are four different requests" (literal digests only) passes.
- H2 "takes exactly one argument" passes (the stub functions have `length === 1`, which is the arity half the plan marks green at red).
- Everything else calls the stub, which throws a plain `Error`: the `toThrow(RequestValidationError)` assertions (H6, H10) fail on the class check, the rest on `not implemented`.

What I do NOT yet know and the green run will show: (a) whether every `REQUIRED_SHAPES` entry of H4 is reached by the 200 seeded requests (if one is not, the green run fails on that entry and the generator or the list is wrong, not the hash); (b) the H4 skipped fraction, which I expect to be well under 5% (mostly equal adjacent elements swapped) but have not measured; (c) the size of `attempted`, expected 10,000-20,000.

### 2.4.1 Observed (commit 4 red), `m3b1-c4-red-unit.txt`

**38 failed, 96 passed, 134 tests, 5 files: prediction exactly right.**

### 2.5 Commit 4 GREEN (real `request-hash.ts`), predicted before the run

Prediction: **134 passed, 0 failed.** Where I could be wrong, in order of likelihood:

1. **H4 coverage guard**: one of the 28 `REQUIRED_SHAPES` may not be reached by the 200 seeded requests (for example `messages.*.content.*.isError` or `responseFormat.name`). If so the test fails on `expect(covered).toContain(<shape>)`; the fix is the generator or the list, recorded as my error.
2. **H4 skip budget**: I predict the skipped fraction between 0.5% and 3% (equal adjacent elements swapped, in free-JSON arrays such as `[null, null]`), under the 5% limit; `attempted` between 10,000 and 25,000. Not measured before now.
3. **H1 goldens**: my hand-written canonical strings could contain a typo (key order or escaping); then fixture n fails on the document comparison before the digest. Fixture 2 (non-ASCII, `\"`, `\n`) is the riskiest.
4. Lint on the implementation: none expected.

### 2.5.1 Observed (commit 4 green), `m3b1-c4-green-unit.txt` (+ lint, typecheck clean)

**134 passed, 0 failed, 5 files: the pass/fail prediction is right.** Details of my numeric predictions:

- H1 goldens: all four fixtures matched on the first run (hand-written strings were correct, including the non-ASCII and escaped fixture 2). Right.
- H4 coverage guard: every one of the 28 required shapes was reached. Right.
- H4 report line, verbatim: `H4 mutations: attempted=9191 asserted=9170 skipped_noop=21 skipped_invalid=0 skipped_fraction=0.0023 excluded_shapes=messages.*.content.*.type,messages.*.role,responseFormat.type`.
  - `attempted` **9,191: my prediction (10,000 to 25,000) was wrong**, too high.
  - skipped fraction **0.23%: my prediction (0.5% to 3%) was wrong**, too high. 21 no-ops, 0 invalid requests (the `minLength` rule in the generator of mutations avoids the invalid ones by construction).
  - The 5% budget holds with a large margin. The excluded shapes are exactly the three allowed discriminators.

Two lint/type slips of mine on the way to a clean red state, kept: `m3b1-c4-red-lint-FAILED-run1-2-style-errors.txt` (cast style, generic on `Array.from`) and `m3b1-c4-red-typecheck-FAILED-run1-array-from-generic.txt` (`Array.from<T>` types the source, not the result).

### 2.6 Commit 5 RED (`response-bytes.ts` stub; `response-bytes.test.ts`, 14 tests), predicted before the run

Counts (by hand): B1 3 (two goldens + every-field), B2 5 (meta exclusion, 200-response key order, 3 smuggled keys), B3 6 (4 invalid inputs, canary, frozen/fresh) = **14 tests**. Whole package 134 + 14 = **148 tests, 6 files**.

Prediction: **134 passed, 14 failed.** No new test can pass at red: every one calls a stub that throws a plain `Error` (the `toThrow(TypeError)` assertions fail on the class check). Lint and typecheck were clean at the first attempt (`m3b1-c5-red-lint.txt`, `m3b1-c5-red-typecheck.txt`).

### 2.6.1 Observed (commit 5 red), `m3b1-c5-red-unit.txt`

**14 failed, 134 passed, 148 tests, 6 files: prediction exactly right.**

### 2.7 Commit 5 GREEN (real `response-bytes.ts`): PROCESS SLIP, prediction NOT written before the run

**I ran the green run before writing this prediction, which breaks the run rule ("predictions written BEFORE runs").** The expectation I held in my head was 148 passed, 0 failed, with the goldens as the only real risk (hand-written strings, a non-ASCII fixture), but that cannot be verified as prior, so it does **not** count as a prediction and the result below is **not** scored as "right". Observed (`m3b1-c5-green-unit.txt`): **148 passed, 148 total, 6 files**; the golden byte comparison and the independent `sha256sum` digests both matched on the first run.

### 2.8 Commit 6 RED (`testing/fake-provider.ts` stub; `fake-provider.test.ts`), predicted before the run

Counts (by hand): P1 2, P2 1, P3 5, P4 8 (7 kinds + adapter id), P5 4, P6 5 = **25 tests**. Whole package 148 + 25 = **173 tests, 7 files**.

Prediction: **148 passed, 25 failed.** Every new test calls `createFakeProvider`, whose stub throws, so none can pass at red. Lint and typecheck were clean on the first attempt (`m3b1-c6-red-lint.txt`, `m3b1-c6-red-typecheck.txt`).

### 2.8.1 Observed (commit 6 red), `m3b1-c6-red-unit.txt`

**25 failed, 148 passed, 173 tests, 7 files: prediction exactly right.**

### 2.9 Commit 6 GREEN (real `testing/fake-provider.ts`), predicted BEFORE the run

Prediction: **173 passed, 0 failed.** Where I could be wrong, most likely first:

1. **Lint** on the implementation (not the tests): typed-lint rules on `new ProviderError(...)` used as a statement, on the `try/catch` in `complete`, or on optional-property typing with `exactOptionalPropertyTypes` (`httpStatus: undefined` passed into `ProviderErrorInit`, which I declared `number | undefined`). Possible, not certain.
2. P6 canary test: the `inspect(..., { showHidden: true })` output could surface something I did not expect, but the key is only in a closure, so I expect no hit.
3. P1 literals (`inputTokens: 42`, `outputTokens: 23`): derived by hand from `wc -c` (168 bytes) and the text length; an off-by-one in either would fail that one test.

### 2.9.1 Observed (commit 6 green), `m3b1-c6-green-unit.txt`

**173 passed, 0 failed, 7 files: prediction right**, including the two hand-derived literals (42 and 23) and the canary test. Lint (`m3b1-c6-green-lint.txt`), typecheck (`m3b1-c6-green-typecheck.txt`) and build (`m3b1-c6-green-build.txt`) are clean on the first attempt, so risk 1 did not materialise. `dist/testing/{index,fake-provider}.{js,d.ts}` are emitted (the `./testing` subpath resolves to real files). Interim debug-code grep: still 0 hits. `prettier --check packages/providers docs/results/m3b1-predictions.md`: clean.

### 2.10 Commit 7 RED (store types, `keys.ts`/`entry.ts`/`memory.ts` stubs; `store/memory.test.ts` runs the shared contract), predicted before the run

Counts (by hand): SC1 1, SC2 1, SC3 1, SC4 1, SC5 5, SC6 1, SC7 3, SC8 7, SC9 4 + SC9b 1, SC10 6, SC11 5 + SC11b 1, SC12 1, SC13 4, SC14a/b/c 3 = **45 tests** (1 file). Whole package 173 + 45 = **218 tests, 8 files**.

Prediction: **173 passed, 45 failed.** Every contract test first calls `forOrg` (or `createMemoryRecordingStore`), whose stub throws `not implemented`. The tests that expect `InvalidRecordingKeyError` cannot pass either, because the stub throws a plain `Error`. So none can pass at red.

Before this prediction, two things were fixed that I did not save as raw runs: a typecheck failure in `test-support/store-contract.ts` (`unknown` not assignable to `JsonValue` for tool-call arguments) and one lint error (`no-unnecessary-type-assertion` on a spread). Both were in the new test helper, not in `src`. After the fixes `tsc --noEmit`, `eslint` and `prettier --check` are clean.

### 2.10.1 Observed (commit 7 red), `m3b1-c7-red-unit.txt`

**45 failed, 173 passed, 218 tests, 8 files: prediction exactly right.** All 45 fail with `not implemented (createMemoryRecordingStore)`. Process note: the first attempt at saving this run used `pnpm ... test`, which does not exist in the package (the script is `test:unit`), so it produced an empty file; it was overwritten by the correct run and nothing else was kept from it. The same 45/173 was already seen in an unredirected run just before.

### 2.11 Commit 7 GREEN (real `keys.ts`, `entry.ts`, `memory.ts`), predicted BEFORE the run

Prediction: **218 passed, 0 failed.** Where I could be wrong, most likely first:

1. **SC14a/b/c (`__proto__`)**: Zod's strict object or `canonicalJson` could treat an own `__proto__` key in the free-JSON parts differently from what the hash tests showed for requests (H7 covers the request through `parseProviderRequest`, not through `JSON.parse` of a stored entry). If the key is dropped on the read path, SC14c fails while SC14a may pass.
2. **SC2 / SC6 shape**: `toEqual` against `{format, v, orgId, ...recording}` will fail if Zod's parse adds or drops an optional key (`exactOptionalPropertyTypes`), or if a put returns references shared with the caller's JSON.
3. **SC13** `z.iso.datetime()` might reject `...000Z` or accept `'yesterday'`; I expect the strict default (UTC `Z`, fractional seconds allowed) to accept the fixture and refuse the string.
4. **Lint** on the implementation: `attempt()` returning a promise from a non-async function, or `asserts` functions in typed lint.

### 2.11.1 Observed (commit 7 green), `m3b1-c7-green-unit.txt`, `m3b1-c7-green-lint.txt`, `m3b1-c7-green-typecheck.txt`

**218 passed, 0 failed, 8 files: prediction right**, including the three `__proto__` tests (risk 1 did not materialise: the own key survives `JSON.parse`, Zod and `canonicalJson`), the `toEqual` shape checks (risk 2) and the timestamp rows (risk 3). Risk 4 (lint) did not materialise either. One typecheck error appeared on the first implementation attempt (`'orgId' is specified more than once` in `memory.ts`, from spreading an entry that already has `orgId` after an explicit one); fixed by passing the entry directly. That run was not saved, and lint was clean before and after the one-line fix.

### 2.12 Commit 8 RED (`store/file.ts` stub; `store/file.test.ts` runs the SAME contract against the file store plus F1-F7), predicted before the run

Counts (by hand): the contract again, 45 tests; F1 1, F2 1, F3 1, F4 1, F5 1, F6 2, F6b 1, F7 1 + 6 rows = 15 specific tests. New tests **60** (1 file). Whole package 218 + 60 = **278 tests, 9 files**.

Prediction: **218 passed, 60 failed.** Every contract test and F1-F6b builds its harness with `createFileRecordingStore`, whose stub throws. The F7 rows cannot pass vacuously: they require a `RangeError` with a fixed message, and the stub throws a plain `Error`. Typecheck, lint and prettier were clean on the first attempt for this state.

### 2.12.1 Observed (commit 8 red), `m3b1-c8-red-unit.txt`

**60 failed, 218 passed, 278 tests, 9 files: prediction exactly right.**

### 2.13 Commit 8 GREEN (real `store/file.ts`), predicted BEFORE the run

Prediction: **278 passed, 0 failed.** Where I could be wrong, most likely first:

1. **F7 NUL row**: `path.resolve` does not reject a NUL byte, so `entryPath` needs its own check; if I forgot that the row would fail. I have written the check.
2. **F4 (10 concurrent puts)**: temp-file names come from a process-wide counter plus a content hash, and the final name is created with `link()` (fails with `EEXIST` for the losers). If `link()` is not supported by `/tmp` on this WSL2 mount, every put would fail with `EPERM`/`ENOTSUP`, and so would most of the contract. I expect ext4 to support it.
3. **F2**: `readdir(..., { recursive: true, withFileTypes: true })` reports `parentPath` on Node 26; if the field were named differently the listing would be wrong. Tests use it already in the harness, so a mistake would show up across the whole contract, not in one test.
4. **F6b**: the error code for reading below a regular file is `ENOTDIR` on Linux; I expect no surprise.
5. **Lint**: a typed-lint complaint about `unlink(...).catch(() => undefined)` or the module-level counter.

### 2.13.1 Observed (commit 8 green)

- **First attempt, `m3b1-c8-green-FAILED-F7-orgid-unit.txt`: 277 passed, 1 failed (FAILED, prediction wrong).** The failing test was F7 row "orgId ..": `entryPath` returned a path instead of throwing. Root cause: I built the expected prefix with `path.join('v1','orgs',orgId,'recordings')`, and `join` normalises `..` away, so the prefix became `<root>/v1/recordings/` and the normalised path matched it. This was not among my five listed risks (risk 1 was the NUL row, which passed). It is exactly the weakness F7 exists to catch: the public validators reject `..` for every store call, so no contract test could have found it. Fix: build the prefix by string concatenation.
- **Rerun, `m3b1-c8-green-unit.txt`: 278 passed, 0 failed, 9 files.** Both contract runs (memory and file) pass, including F4 (10 concurrent puts, `link()` works on this filesystem: risk 2 did not materialise) and F6b (`ENOTDIR`: risk 4 did not materialise). Lint (`m3b1-c8-green-lint.txt`) and typecheck (`m3b1-c8-green-typecheck.txt`) are clean; prettier is clean.

### 2.14 Commit 9 RED (`modes.ts` stub, real `clock.ts`; `modes.test.ts`), predicted before the run

Counts (by hand): M1 1, M2 1, M3 1, M4 2 (memory, file), M5 7 kinds + 2 = 9, M6 1, M7a 1, M7b 1, M8a 1, M8b 1, M9 1, M10a 1, M10b 1, M11 1, M12a 2, M12b 1, M12c 1, M13 3 modes x 2 = 6, M14 1, M15 1, H6b 1, M16a 1, M16b 1, M17 1 = **39 tests** (1 file). Whole package 278 + 39 = **317 tests, 10 files**.

Prediction: **278 passed, 39 failed.** Every test calls `createProvider`, whose stub throws a plain `Error`. The tests that expect a specific class (M7b, M12a, M12b and M12c expect `TypeError` or `InvalidRecordingKeyError`) cannot pass on a plain `Error`, and M13's `build()` calls `createProvider` before `complete`, so it cannot pass vacuously either. Before the red run, lint found one error in the new test file (`prefer-promise-reject-errors` on a helper typed `unknown`); fixed by typing the helper parameter as `Error`. Typecheck was clean on the first attempt.

### 2.14.1 Observed (commit 9 red), `m3b1-c9-red-unit.txt`

**39 failed, 278 passed, 317 tests, 10 files: prediction exactly right.**

### 2.15 Commit 9 GREEN (real `modes.ts`; `assertRecordingId` and `assertSampleIndex` split out of `keys.ts`), predicted BEFORE the run

Prediction: **317 passed, 0 failed.** Where I could be wrong, most likely first:

1. **M4 (ten concurrent recorders)**: the assertion "exactly one result has `origin: 'live'`" holds only if the store's first-write-wins is atomic per call. It should, for both stores (proved in the contract). The file variant is the riskier one.
2. **M14 / M1 latency literals (7 and 2)**: these depend on the implementation reading the injected clock exactly twice per timed region. I wrote the implementation to do so, but a third read anywhere would change the literal.
3. **M10b**: 50 replays from a fresh file-store instance: each `get` reads and re-verifies (re-hashes) the entry. Slow only if hashing is unexpectedly expensive; I do not expect a timeout (Vitest default 5 s).
4. **M16a**: whether the request the inner receives keeps the own `__proto__` key depends on my deep copy (`withoutUndefined`), which H7 already exercises for the hash.
5. **Lint** on the implementation (a `switch` over `config.mode` with a `default` on a `never`, the `Object.hasOwn` guard).

### 2.15.1 Observed (commit 9 green), `m3b1-c9-green-unit.txt` (+ lint, typecheck, build clean)

**317 passed, 0 failed, 10 files: prediction right on the first attempt.** The clock literals (7 and 2) held, so the implementation reads the injected clock exactly twice per timed region; M4 holds for both stores; M16a/M16b show the `__proto__` key reaches the inner adapter and the store as data. Lint, typecheck and build are clean on the first attempt (`m3b1-c9-green-lint.txt`, `-typecheck.txt`, `-build.txt`). Interim debug-code grep: still 0 hits (baseline 0). `prettier --check` on the providers sources is clean.

## 5. Score card of my predictions so far (commits 1-6)

Right: all red and green pass/fail counts of commits 3, 4, 6 and the red of commit 5; install and lint-probe prediction (except 34 vs 35-45 lines). Wrong: stats baseline count (148/12, not 127/9: low-confidence, flagged), format baseline (PROJECT_PLAN.md fails Prettier before any change of mine), db integration baseline (Docker is down), H4 `attempted` (9,191 not 10,000-25,000) and skipped fraction (0.23% not 0.5%-3%). **Not scored:** the commit 5 green run, because I ran it before writing the prediction (process slip, section 2.7). Lint and typecheck for this state are in `m3b1-c5-green-lint.txt` and `m3b1-c5-green-typecheck.txt`.
