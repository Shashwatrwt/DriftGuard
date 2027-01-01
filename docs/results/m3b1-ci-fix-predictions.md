# M3b-1 CI fix predictions (written BEFORE each run; observed values are appended after)

Failure under repair: PR #31, GitHub Actions, `packages/providers/src/request-hash.test.ts`, the H4 property test hit vitest's default 5000 ms timeout (333 of 334 passed). It passes locally. Scope: a per-test timeout on H4 (and on any other test that measures over 2000 ms locally). No change to the workload (200 requests, every leaf), no assertion weakened, no global `testTimeout`.

## 1. Baseline (default limits, verbose reporter), predicted before the run

Command: `pnpm --filter @driftguard/providers exec vitest run --reporter=verbose`, output to `m3b1-ci-fix-baseline.txt`.

Prediction: **334 passed, 0 failed, 12 files.** H4 takes roughly **0.8 to 1.1 s** locally (earlier runs in this slice printed 829 ms and 1028 ms for it, see `m3b1-c4-green-unit.txt` and `m3b1-c6-red-unit.txt`). At most **one** test is over 1000 ms (H4); none is over 2000 ms. Low confidence on the exact figure, because the timing depends on machine load; I expect the order of magnitude, not the digit.

### 1.1 Observed (baseline), `m3b1-ci-fix-baseline.txt`

**334 passed, 0 failed, 12 files; total duration 3.73 s. Prediction right on the counts, WRONG on the H4 time: H4 took 2718 ms, not 0.8 to 1.1 s** (2.5 to 3.4 times my estimate; the earlier 829 ms and 1028 ms figures were taken when fewer test files ran alongside it). **H4 is the only test over 1000 ms, and the only one over 2000 ms.** H4 is therefore already at 54% of the 5000 ms default on this machine, so a slower or busier CI runner crosses it without any logic change.

## 2. Reproduce red under a CPU cap, predicted before the run

Command: the same verbose run inside `systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 -p CPUQuota=100%`, output to `m3b1-ci-fix-cpu-limit-red.txt`. The cap gives the whole scope (all 12 workers) one core, like a loaded CI runner. If the `cpu` controller is not delegated to the user scope, `systemd-run` will either fail or ignore the property; I will say which.

Prediction: the cap is applied, **H4 fails with `Test timed out in 5000ms`**, and the other 333 tests pass. Confidence about 65%: the baseline shows H4 at 2718 ms with several cores, and one shared core should multiply that by about 2 to 4, but I do not know how much of the 2718 ms was already contention. If H4 stays under 5000 ms I will report "did not reproduce" and not claim otherwise.

### 2.1 Observed (CPU cap), `m3b1-ci-fix-cpu-limit-red.txt`

**Did NOT reproduce: prediction wrong.** The cap was applied (total suite duration 7.73 s against 3.73 s in the baseline, so about double), but H4 took **2163 ms**, under both 5000 ms and its own baseline time, and all 334 tests passed. Probable reason, not verified: H4 started early in the run, while the other workers were still importing, so it was not yet competing with them; the cap slowed the whole suite without stretching this one test. The machine has 4 cores and vitest starts 12 workers, so it is already oversubscribed in the baseline. **I could not reproduce the CI timeout locally; the fix below is sized from the measured baseline (2718 ms), not from a reproduced failure, and I cannot claim the red was reproduced.**

## 3. Fix, predicted before the run

Change: `request-hash.test.ts`, H4 only: pass `30_000` (ms) as the third argument of `it()`, with a comment. 30 s is 11 times the slowest local measurement (2718 ms) and 6 times the default that CI hit. No other test measured over 2000 ms (the baseline lists H4 alone over 1000 ms), so no other test gets a timeout. The workload (200 requests, about 9,000 mutations), every assertion and the 5% skipped-no-op bound are untouched; no global `testTimeout`.

Prediction, default limits: **334 passed, 0 failed, 12 files; H4 again about 2 to 3 s** (the timeout changes only the ceiling, not the work). Capped run: **334 passed, H4 under 5000 ms again** (it did not fail before, so this proves nothing new about the fix; I run it only because the task asks for it). Lint, typecheck and Prettier: clean (a numeric literal with a separator and a comment).

### 3.1 Observed (after the fix)

- **Default limits, `m3b1-ci-fix-green.txt`: 334 passed, 0 failed, 12 files, 3.69 s; H4 2672 ms. Prediction right** (2 to 3 s). H4 is still the only test over 1000 ms.
- **CPU cap, `m3b1-ci-fix-cpu-limit-green.txt`: 334 passed, 0 failed, 7.67 s; H4 2087 ms. Prediction right**, with the caveat already stated: this run proves nothing about the fix, because the same run passed before the fix (red was not reproduced).
- **Lint** (`m3b1-ci-fix-lint.txt`): exit 0, no findings. **Prettier** (`m3b1-ci-fix-prettier.txt`): clean for the test file and this predictions file.
- **Typecheck: my mistake, kept as `m3b1-ci-fix-typecheck-FAILED-bad-flag.txt`.** I forwarded `--concurrency=1` (a Turbo flag) to the package script, and `tsc` rejected it (`TS5023 Unknown compiler option`). It says nothing about the code. Rerun without the flag: `m3b1-ci-fix-typecheck.txt`, exit 0, no findings. The same flag was harmlessly accepted by ESLint, so the lint run did execute normally.
- **What is NOT established:** that CI now passes. I could not reproduce the CI timeout locally, so the only evidence is the margin (30 s against a measured 2.7 s, 11x) and that nothing else in the file changed. The real confirmation is the next CI run of PR #31.
