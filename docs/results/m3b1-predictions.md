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

## 6. Commit 10 (public API, secrets) and commit 11 (ADR, sabotage, verify)

Owner rule from here on (2027-01-01): every run is kept raw, including failing lint/typecheck runs and wrong-command runs, and the prediction is written before the run. Every run below goes to a `m3b1-c10-*` or `m3b1-c11-*` file.

### 6.1 Step 10-0: wire the new modules into `index.ts` (no behaviour change), predicted before the run

Change: `index.ts` additionally exports `createProvider`, `systemClock`, `createMemoryRecordingStore` (still the version with test hooks at this step), `createFileRecordingStore` and the types `ProviderConfig`, `LiveConfig`, `RecordConfig`, `ReplayConfig`, `Clock`, `RecordingStore`, `OrgRecordingStore`, `RecordingKey`, `RecordingMeta`, `NewRecording`, `RecordedEntry`, `PutResult`, `FileStoreOptions`. `providerIdSchema` and `withoutUndefined` are NOT exported.

Prediction: unit **317 passed, 0 failed, 10 files** (nothing tests the index surface yet except `package-shape`); lint clean; typecheck clean. Possible surprise: a `verbatimModuleSyntax`/`isolatedModules` complaint about a re-exported type written as a value export (I use `export type {}` for types).

### 6.1.1 Observed (step 10-0), `m3b1-c10-0-unit.txt`, `-typecheck.txt`, `-lint.txt`

**317 passed, 0 failed, 10 files; typecheck and lint exit 0 with no findings: prediction right.**

### 6.2 Step 10-1 RED: `public-api.test.ts` (A1), written against the current code, predicted before the run

Owner decisions implemented by this test: the public `createMemoryRecordingStore` and `createFileRecordingStore` return exactly `RecordingStore` (no `dump`, `writeRaw`, `count`, `readRaw`), the inspectable memory store lives in `./testing`, and `providerIdSchema`, `withoutUndefined` (and the other store internals) are not exported from `index.ts`.

Tests (7, by hand): A1a the exact export list of `.` (22 names, literal); A1b the exact export list of `./testing` (`createFakeProvider`, `createInspectableMemoryRecordingStore`); A1c no internals in either (`providerIdSchema`, `withoutUndefined`, `entryPath`, `buildEntry`, `entrySchema`, ...); A1d public memory store has only `forOrg` at runtime, and the org-bound store only `get`, `orgId`, `putIfAbsent`; A1e the same for the file store; A1f type-level: the return types equal `RecordingStore` and have no `dump`/`writeRaw`/`count`/`readRaw` (`expectTypeOf`, checked by `tsc`, not by Vitest); A1g the inspectable store has exactly `count`, `dump`, `forOrg`, `readRaw`, `writeRaw`.

Prediction, Vitest: **3 failed (A1b, A1d, A1g), 321 passed, 324 tests, 11 files.** A1a passes because step 10-0 already exported the values; A1c and A1e pass because nothing leaks there today; A1f has no runtime assertion so it passes in Vitest. Prediction, `tsc --noEmit`: **fails**, with errors only in `public-api.test.ts`: the missing `createInspectableMemoryRecordingStore` (1 error) and the four `not.toHaveProperty` assertions on the memory store type (about 4 errors; I do not know how many lines `expectTypeOf` prints per failure, so I predict 5 to 8 error lines and no error in the file-store assertions). Lint: clean, except possibly a rule on `import * as`.

### 6.2.1 Observed (step 10-1 red), `m3b1-c10-1-red-{unit,typecheck,lint}.txt`

- **Vitest: 3 failed (A1b, A1d, A1g), 321 passed, 324 tests, 11 files: prediction exactly right.**
- **`tsc`: 6 error lines, all in `public-api.test.ts`: prediction right** (5 to 8 predicted). One `toEqualTypeOf<RecordingStore>` error on the memory store type, four `not.toHaveProperty` errors (`dump`, `writeRaw`, `count`, `readRaw`), and the missing `createInspectableMemoryRecordingStore`. No error on the file-store or org-store assertions, as predicted.
- **Lint: 3 errors, prediction WRONG** (I predicted clean). All three are `no-unsafe-*` on the line that uses the not-yet-existing `testing.createInspectableMemoryRecordingStore`, a consequence of the missing export. Not a problem with the test design.

### 6.3 Step 10-2 GREEN: narrow the public memory store, inspectable store in `./testing`, predicted before the run

Change: `store/memory.ts` gets `createInspectableMemoryRecordingStore(): MemoryRecordingStore` (the current implementation) and `createMemoryRecordingStore(): RecordingStore`, a wrapper that returns an object with only `forOrg`. `testing/index.ts` exports the inspectable one. `memory.test.ts` and `modes.test.ts` switch to the inspectable store (they use `count()`, `writeRaw()`).

Prediction: unit **324 passed, 0 failed, 11 files**; typecheck clean; lint clean (the three unsafe-call errors disappear with the missing export). Where I could be wrong: `modes.test.ts` has a helper typed with `ReturnType<typeof createMemoryRecordingStore>`, which my rename must also reach; if the replace misses it, `tsc` fails there.

### 6.3.1 Observed (step 10-2 green), `m3b1-c10-2-green-{unit,typecheck,lint}.txt`

**324 passed, 0 failed, 11 files; typecheck and lint exit 0 with no findings: prediction right**, including the `ReturnType<typeof createMemoryRecordingStore>` risk (the `sed` rename reached it). The A1 type assertions and the runtime checks for the narrowed stores now pass.

### 6.4 Step 10-3: secrets tests X1, X1b, X1c, X2, X3 (`secrets.test.ts`, `test-support/canary-scan.ts`), predicted before the run

These tests check behaviour that already exists (commit 3 made `ProviderError` cause-free, commit 9 drops raw inner errors), so there is no honest "red" for them: they are expected to pass on the first run, and the sabotage runs S3, S10, S10b, S18 (and a type-level S19) are what show they can fail. I say so here rather than pretend a red step.

Tests (by hand): X1a 2 (memory and file store), X1b 3 (pino `err` serializer on every thrown error; a real pino logger into an in-memory stream; positive control on the RAW inner errors), X1c 1 (every key path in every stored entry is in a literal allowlist, free-JSON subtrees are opaque), X2 3 (leaky response headers; leaky nested key; positive control: a canary planted in a file is found by the scanner), X3 1 (type-level key sets of `ProviderRequest`, `ProviderResponse`, `CallContext`, `NewRecording`, `RecordedEntry`, `RecordingMeta`, `CallMeta`, `ProviderErrorInit`, with no `apiKey`/`headers`/`authorization`/`baseUrl` key in any). **10 new tests**, package **334 tests, 12 files**.

Scenario for X1a/X1b: one fake provider built with `apiKey` and two header values that are the canary; record mode; 1 success, 7 injected failures (one per kind, with `httpStatus` 503), 3 raw inner errors (canary in the message; in a `cause`; in `response.headers`) and 1 leaky response (canary in a `headers` key) = **11 thrown errors, 1 stored entry**. The test asserts those two counts, so the scan cannot be vacuous.

Prediction: **334 passed, 0 failed**. Where I could be wrong, most likely first:

1. **X1b key set**: I expect the enumerable keys of `pino.stdSerializers.err(providerError)` to be a subset of `type, message, stack, kind, retryable, provider, httpStatus, retryAfterMs`. If this pino version also emits `name` or a non-enumerable `raw` that shows up, that test fails and I will record the real set.
2. **X1c allowlist**: I may have missed a path that legitimately appears (for example the shape of `toolChoice` or `params.stop[]`). It fails loudly with the unexpected path.
3. **Lint** on the new tests (`import pino` default export typing, `no-unsafe-*` on `unknown` error objects).
4. **X3** needs `tsc`, not Vitest: the runtime assertion is trivial, so the typecheck run is what counts.

### 6.4.1 Observed (step 10-3)

- **Vitest, `m3b1-c10-3-unit.txt`: 334 passed, 0 failed, 12 files: prediction right**, so all four listed risks (pino key set, allowlist, type-level sets, canary scans) did not materialise. Typecheck (`m3b1-c10-3-typecheck.txt`) exit 0, so X3 holds.
- **Lint, `m3b1-c10-3-lint-FAILED-3-errors.txt`: 3 errors (FAILED).** I had listed "lint on the new tests" as risk 3, so the class was predicted, not the content: `no-useless-assignment` on a trailing `sampleIndex++`, and two `non-nullable-type-assertion-style` on `message as Error` after array destructuring. Fixed in the test file only.
- **Reruns after the fix: `m3b1-c10-3-lint.txt` (exit 0), `m3b1-c10-3b-unit.txt` (334/334, 12 files), `m3b1-c10-3b-typecheck.txt` (exit 0), `m3b1-c10-3b-build.txt` (exit 0).**

### 6.5 Commit 11, sabotage S1-S19: predictions, written before any sabotage run

Procedure for each: one change to one source file (backups of all ten source files taken once, up front, in the scratchpad); run the whole providers unit suite (or `tsc` for S19) into `m3b1-sab-S<n>.txt`; restore with `cp`; prove with `cmp` against the backup. A sabotage "passes" (the tests bite) only if at least one NAMED test fails. Extra failures are recorded, not hidden. A sabotage whose named test does not fail is a finding.

Two predictions from the approved plan are corrected here before running, because reading the code again showed they were wrong: (a) S6 as written (drop the org segment from the path only) would make the path assertion throw for every call, so I sabotage the layout consistently (path and expected prefix both lose the org segment), which is the realistic bug; (b) S11 cannot produce a `CacheMissError` at turn 2, because the request keys come from the request fixtures, not from response bytes; M15's `"id":"call_1"` assertion and the golden bytes are what should fail.

| #    | The one change                                                       | Predicted failing test(s) (named)                                                                                                                                                                              | Possible survivor / note                                                                                                     |
| ---- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| S1   | `canonicalRequestDocument` drops `params.seed`                       | H4 (leaf `params.seed`), H1 fixture 2 and the golden digest test                                                                                                                                               | none expected                                                                                                                |
| S2   | replay: remove the `inner` guard and call a smuggled inner on a miss | M7b (construction must throw)                                                                                                                                                                                  | no test drives a hostile miss, so only M7b should fail                                                                       |
| S3   | response schema `strictObject` to `looseObject` (top level)          | B3 (unknown key accepted), SC7 response row, M5 leaky-response test, X1a (both), X2a                                                                                                                           | X2b (nested key) should survive: the nested tool-call object is still strict                                                 |
| S4   | `canonicalJson` replaced by `JSON.stringify` in the request document | H3 (key-order property) and H1 goldens                                                                                                                                                                         | none expected                                                                                                                |
| S5   | memory store: every org shares one bucket                            | SC4 [memory] (B gets A's entry, integrity error not null), M11                                                                                                                                                 | none expected                                                                                                                |
| S6   | file store: org segment removed from path and prefix                 | SC4 [file], F2, F3 and the F7 valid-path test                                                                                                                                                                  | none expected                                                                                                                |
| S7   | memory store key drops `sampleIndex`                                 | M9, M8a, SC11b [memory]                                                                                                                                                                                        | none expected                                                                                                                |
| S8   | verify-on-read skips the request re-hash                             | SC8 row "an edited request" (both stores)                                                                                                                                                                      | none expected                                                                                                                |
| S9   | memory `putIfAbsent` overwrites                                      | SC3 [memory], M4 [memory]                                                                                                                                                                                      | file store unaffected                                                                                                        |
| S10  | `callInner` keeps the raw error's message in the new `ProviderError` | X1a (both), X1b serializer, X1b logger, M5 raw-error test                                                                                                                                                      | none expected                                                                                                                |
| S10b | `ProviderError` constructor stores `cause` from its init             | E3 (`err.cause` must be undefined)                                                                                                                                                                             | X1b should SURVIVE: nothing in the modes passes a cause, so only the constructor test sees it (a gap between the two layers) |
| S11  | canonical response drops tool-call ids                               | B1, the response-bytes golden, M15                                                                                                                                                                             | none expected                                                                                                                |
| S12  | file store maps an unparsable entry to `null`                        | F6 (both rows), SC8 "not JSON" and "extra key" [file]                                                                                                                                                          | none expected                                                                                                                |
| S13  | retry table `unknown: true`                                          | E1                                                                                                                                                                                                             | none expected                                                                                                                |
| S14  | memory `forOrg` skips `assertOrgId`                                  | SC5 (5 rows) [memory]                                                                                                                                                                                          | file store unaffected                                                                                                        |
| S15  | `RECORDING_ID_PATTERN` loosened to `^[A-Za-z0-9./-]*$`               | SC9 rows "uppercase", "empty", "65 characters" (both stores), M12c; the `../x` row also fails on the file store only because the error type is a `RangeError` from `entryPath`, not `InvalidRecordingKeyError` | none expected                                                                                                                |
| S16  | remove the under-`recordings/` assertion from `entryPath`            | F7 rows for `..`, `../x`, absolute and `../../escape` (4 rows + `orgId ..` = 5 rows)                                                                                                                           | the NUL row and the valid-path row still pass; NO public-API test should fail, which is why F7 exists                        |
| S17  | record mode skips the initial `get`                                  | M3 (inner calls 2), M17 (inner must not be called)                                                                                                                                                             | none expected                                                                                                                |
| S18  | record mode stores a synthetic entry when the inner throws           | M5 (all 9 rows), X1a (both), X2b                                                                                                                                                                               | X1c should survive (no error path there)                                                                                     |
| S19  | `NewRecording` gets an extra `headers?` key (type only)              | `tsc`: X3 (`NewRecording` and `RecordedEntry` key sets)                                                                                                                                                        | Vitest still passes all 334                                                                                                  |

### 6.5.1 Observed (sabotage), `m3b1-sab-S<n>.txt`, `m3b1-sab-S19-{typecheck,unit}.txt`

Each run used the whole providers suite (334 tests) with one change; all ten source files were restored by `cp` and proven equal to the backups by `cmp` after each sabotage and again at the end (10 of 10 equal). Every sabotage made at least one NAMED test fail, so every one was killed. Failures beyond the named ones are listed, not hidden.

| #    | Failed (of 334)                                                                                                           | Named test(s) failed?                                                               | Prediction check                                                                                                                                                                                                                                                                                                                        |
| ---- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1   | 5                                                                                                                         | H4, H1 (three golden fixtures with `params`)                                        | right; extra: H7 "absent is not the default"                                                                                                                                                                                                                                                                                            |
| S2   | 1                                                                                                                         | M7b                                                                                 | right (only M7b)                                                                                                                                                                                                                                                                                                                        |
| S3   | 16                                                                                                                        | B3 (three rows), SC7 response row (both stores), M5 leaky-response, X1a (both), X2a | right; X2b survived as predicted; extra: B2 (3 rows), B-echo, X1b (2), P3                                                                                                                                                                                                                                                               |
| S4   | 13                                                                                                                        | H3, H1 (four goldens)                                                               | right; extra: M15 and seven fake-provider tests (the fake's default text is derived from the hash)                                                                                                                                                                                                                                      |
| S5   | 2                                                                                                                         | SC4 [memory], M11                                                                   | right                                                                                                                                                                                                                                                                                                                                   |
| S6   | 5                                                                                                                         | SC4 [file], F2, F7 valid-path, F7 `orgId ..`                                        | **partly wrong: F3 did NOT fail** (it survived). F3 copies A's file onto B's path; with the org segment gone both are the same file, `copyFile` onto itself did not error, and B's read then hit verify-on-read and threw `org_mismatch`, which is exactly what F3 expects. So F3 cannot see this bug, SC4 [file] and F2 can. Extra: F5 |
| S7   | 6                                                                                                                         | M9, M8a, SC11b [memory]                                                             | right; extra: X1a memory, X1b (2)                                                                                                                                                                                                                                                                                                       |
| S8   | 2                                                                                                                         | SC8 "an edited request" (both stores)                                               | right                                                                                                                                                                                                                                                                                                                                   |
| S9   | 2                                                                                                                         | SC3 [memory], M4 [memory]                                                           | right                                                                                                                                                                                                                                                                                                                                   |
| S10  | 5                                                                                                                         | X1a (both), X1b (both), M5 raw-error                                                | right                                                                                                                                                                                                                                                                                                                                   |
| S10b | 1                                                                                                                         | E3                                                                                  | right; **X1b survived as predicted**: nothing in the modes passes a cause, so only the constructor test can see a stored cause                                                                                                                                                                                                          |
| S11  | 3                                                                                                                         | B1 (golden, and "every field incl. tool-call ids"), M15                             | right (the approved plan's `CacheMissError`-at-turn-2 prediction was wrong, corrected in 6.5 before the run)                                                                                                                                                                                                                            |
| S12  | 4                                                                                                                         | F6 (both rows), SC8 "not JSON" and "extra key" [file]                               | right                                                                                                                                                                                                                                                                                                                                   |
| S13  | 3                                                                                                                         | E1                                                                                  | right; extra: M5 `unknown`, P4 `unknown`                                                                                                                                                                                                                                                                                                |
| S14  | 5                                                                                                                         | SC5 (5 rows) [memory]                                                               | right                                                                                                                                                                                                                                                                                                                                   |
| S15  | 9                                                                                                                         | SC9 rows uppercase, empty and 65 characters (both stores), M12c                     | right; the `../x` row also failed on BOTH stores (predicted on memory; on the file store it failed because `entryPath` throws a `RangeError`, not `InvalidRecordingKeyError`, as I predicted)                                                                                                                                           |
| S16  | 5                                                                                                                         | F7 rows `orgId ..`, `recordingId ..`, `../x`, absolute, `../../escape`              | exactly right: the NUL row and the valid-path row passed, and no public-API test failed                                                                                                                                                                                                                                                 |
| S17  | 2                                                                                                                         | M3, M17                                                                             | right                                                                                                                                                                                                                                                                                                                                   |
| S18  | 13                                                                                                                        | M5 (all 9 rows), X1a (both), X2a, X2b                                               | right; X1c survived as predicted                                                                                                                                                                                                                                                                                                        |
| S19  | tsc: 3 errors in `secrets.test.ts` (X3: `NewRecording` set, `RecordedEntry` set, secret-shaped-key check); Vitest 334/334 | X3                                                                                  | right                                                                                                                                                                                                                                                                                                                                   |

Notes: S17 has one abandoned edit that was replaced before any run (it still called `store.get`, which would not have been the sabotage); only the clean version was run. S2 is weaker than the plan implied: the replay code never reads `inner`, so a smuggled inner is ignored even without the guard, and only the construction-time check (M7b) fails; the guard is a second layer, not the only one. Score of the sabotage predictions: 19 of 19 kills predicted; one named-test prediction wrong (S6: F3), all other named and "should survive" predictions right.

### 6.6 Post-change integration runs: predictions, written before the runs

**These are post-change runs, NOT baselines** (Docker was down when the baselines were attempted; the db integration baseline is `m3b1-baseline-db-integration-FAILED-no-docker.txt`). They are compared against the recorded M2c-3 evidence: db integration 890 passed + 1 skipped (44 files), api integration 209 (28 files), auth 25 unit (5 files) and 20 integration (8 files). This slice changed no file in `packages/db`, `packages/auth`, `apps/api` or `packages/core`, so I predict the same counts. Caveats: the M2c-3 numbers come from an earlier tree that I have not re-run; a count mismatch may come from work between then and now (the tree has other uncommitted changes from earlier milestones) rather than from this slice, and I would say so instead of blaming either side without evidence. Known flakes in the db/api suites are recorded in memory notes (M2b-1); a failure that passes on rerun is kept with both runs.

Predictions: db integration **890 passed + 1 skipped, 44 files**; api integration **209 passed, 28 files**; auth unit **25 passed, 5 files**; auth integration **20 passed, 8 files**.

### 6.6.1 Observed (post-change integration runs; NOT baselines)

`m3b1-post-db-integration.txt`: **890 passed | 1 skipped, 44 files. `m3b1-post-api-integration.txt`: 209 passed, 28 files. `m3b1-post-auth-integration.txt`: 20 passed, 8 files.** All three equal the recorded M2c-3 evidence and my predictions, so nothing in those packages moved. This shows no regression from this slice in those suites; it says nothing about the providers package, which none of them import.

### 6.7 Final verify: predictions, written before the runs

All runs go to `m3b1-final-*`. Prediction: `pnpm format:check` **fails, on `PROJECT_PLAN.md` only** (accepted by the owner; any other file listed is a defect of mine, most likely the ADR, the notes or a test helper). `pnpm lint` and `pnpm typecheck` (`--concurrency=1`) **9 successful, 9 total** (the baseline was 8 of 8, the ninth task is the new package). `pnpm build` **9 successful**, with no baseline to compare (none was taken). Unit suites equal the baselines: core **334 / 11 files**, db **208 / 10**, auth **25 / 5**, api **495 / 25**, stats **148 / 12**, providers **334 / 12** (the baseline had no providers package). Final debug-code grep: **0 hits**, equal to the baseline. Lockfile: unchanged since `m3b1-lockfile.txt` (34 added lines, importer block only). Possible surprise: Turbo cache replays (a `FULL TURBO` run would not re-run the tasks), which I will note if it happens.

### 6.7.1 Observed (final verify), `m3b1-final-*.txt`

- **format:check: fails on `PROJECT_PLAN.md` only (FAILED as predicted, accepted by the owner).** `m3b1-final-format.txt` lists no other file, so the ADR, the notes and every new source and test file are Prettier-clean.
- **lint 9 successful of 9, typecheck 9 of 9: prediction right on the counts. The surprise I listed happened: "Cached: 8 cached, 9 total"**, so only the providers package actually re-ran; the other eight tasks replayed from Turbo's cache (their inputs did not change). The per-package providers lint and typecheck were run directly and are in `m3b1-c10-3-lint.txt` and `m3b1-c10-3b-typecheck.txt`.
- **build: 6 successful of 6** (5 cached). I predicted "9"; wrong, only six packages have a build task. There is no baseline build to compare.
- **Unit suites, equal to the baselines and to the prediction:** core 334/11, db 208/10, auth 25/5, api 495/25, stats 148/12, providers 334/12.
- **Final debug-code grep: 0 hits**, equal to the baseline (`m3b1-debug-grep-final.txt`).
- **Lockfile:** `git diff --stat pnpm-lock.yaml` is now empty because the owner has committed the scaffold commit that contains it; the diff taken before that commit is `m3b1-lockfile.txt` (34 added lines, importer block only, no new resolved package).

## 5. Score card of my predictions (commits 1-6, then 7-11 below)

Right: all red and green pass/fail counts of commits 3, 4, 6 and the red of commit 5; install and lint-probe prediction (except 34 vs 35-45 lines). Wrong: stats baseline count (148/12, not 127/9: low-confidence, flagged), format baseline (PROJECT_PLAN.md fails Prettier before any change of mine), db integration baseline (Docker is down), H4 `attempted` (9,191 not 10,000-25,000) and skipped fraction (0.23% not 0.5%-3%). **Not scored:** the commit 5 green run, because I ran it before writing the prediction (process slip, section 2.7). Lint and typecheck for this state are in `m3b1-c5-green-lint.txt` and `m3b1-c5-green-typecheck.txt`.

**Commits 7-11 (added at the end of the slice).** Right: every red run (commits 7, 8, 9 and the A1 step: the failing counts matched exactly, including the `tsc` error count range for A1); green runs of commits 7 and 9, steps 10-0, 10-2, 10-3 (test counts); the three post-change integration runs (890 + 1 skipped, 209, 20); the unit suites of the other five packages; the Turbo-cache surprise; 18 of 19 sabotage runs fully as predicted. Wrong: commit 8 first green run (F7 row `orgId ..` failed: my `path.join` prefix bug, not among my listed risks); lint predictions for the A1 red step (predicted clean, got 3 errors from the missing export) and step 10-3 (class predicted, content not); sabotage S6 (F3 was predicted to fail and did not); final build task count (predicted 9, observed 6). Sabotage kills: 19 of 19. Process slips after the owner's rule of 2027-01-01: none that I know of; every run has a raw file, including the failing ones (`m3b1-c8-green-FAILED-F7-orgid-unit.txt`, `m3b1-c10-1-red-*`, `m3b1-c10-3-lint-FAILED-3-errors.txt`).
