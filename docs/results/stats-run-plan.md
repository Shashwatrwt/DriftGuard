# S1 full simulation: run plan (pre-run deviations and stages)

Status: **declared 2026-12-17, before any full-run output exists.** Written after the timing pilot and before Stage 1. It does not edit `stats-hypotheses.md` (frozen); it records what the owner decided around it. Every number below comes from a command whose output is in `docs/results/` (named per item).

## 1. Why a plan is needed

The timing pilot projects the full grid, at the pre-registered S, at **8.92 h wall on 4 workers (35.7 CPU-hours)** (`stats-sim-timing.txt`; an earlier pilot gave ≈ 8.1 h, so the projection moves by about ±10% between pilots). That exceeds the 3 h trigger of hypotheses §8 ("Runtime fallback") and falsifies P13 (0.5–6 h). P13 is therefore recorded as **falsified**; this is a finding about the prediction and does not change any threshold.

## 2. Deviations from the pre-registration (owner's decision, 2026-12-17)

| #   | Deviation                                                                                                                                                                                                                                                                                         | Basis                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| R1  | **Runtime fallback applied.** S is halved for the cells at n = 1,000 (4,000 → 2,000) and n = 5,000 (2,000 → 1,000). The four G7 cells (n = 20,000) are not halved; they keep S = 500.                                                                                                            | Pre-registered in hypotheses §8; its trigger (projection > 3 h) is met.                               |
| R2  | **`--lean-power` (a cap on power-curve cells).** G1/G2 cells with Δ ∉ {0, −δ} are capped at S ≤ 2,000 (S ≤ 1,000 at n = 5,000). This is **not** pre-registered; it is a deviation, approved before any output exists.                                                                              | Owner's decision. Hypotheses §9 fixes S for these cells; this is a recorded departure from it.        |

**No criterion C1–C10 reads the power-curve cells.** C1–C3 use validity cells (Δ = 0 and Δ = −δ), C5/C5b use Δ = 0, C6 uses Δ = 0 at n ∈ {100, 300}, C4 and C9 use Δ = −δ and G6, C7 and C8 are not rate criteria, C10 uses G8. The selection procedure's pilot power (`pilotPower` in `sim/analysis.ts`) reads Δ = 0 cells at n ∈ {30, 100, 300}, which are validity cells in Stage 1 at the pre-registered S. Power-curve cells therefore only feed the descriptive power curves, whose precision is lower, not any decision.

**R1 does reduce precision for validity cells** at n = 1,000 and 5,000, and those cells do enter C1–C3 and C5. The thresholds stay as pre-registered; the margin between the threshold and the nominal rate shrinks (table in §4). A cell within 2 MCSE of a threshold is reported as marginal, as the hypotheses already require.

**Finding: R2 changes nothing as the stages are declared.** At n ≥ 1,000 the cap (2,000 / 1,000) equals the halved S from R1, so in Stage 2 it alters no cell (asserted in `sim/stages.test.ts`). In Stage 1 every cell is at its pre-registered S by the owner's declaration, so R2 applies to no cell there either. R2 is kept in the code as an approved option; it has no effect on this run. If the owner wants the ≈ 1.3 h saving it would give, it would have to be applied to Stage 1 power-curve cells (n ≤ 300, Δ ∉ {0, −δ}), which is a further deviation needing a new decision and an addendum to this file before Stage 1 starts. Not done: the owner decided on 2026-12-17 to keep it inert (§2a).

## 2a. Owner's decisions on the two open points (2026-12-17, before any full-run output exists)

1. **Lean-power stays as declared (inert).** It is not applied to Stage 1 power-curve cells. Stage 1 runs every cell at its pre-registered S. The ≈ 1.3 h saving is forgone; the projected total stays ≈ 7.26 h.
2. **The four G7 cells (n = 20,000) stay in Stage 2** at their pre-registered S (500; BCa on 200 replicates).

Both cell-list hashes in §3 were re-checked against a fresh `sim --tier full --dry-run` after these decisions and match: Stage 1 `de26d529…ed8b7` (448 cells), Stage 2 `0d8553dd…7bb4` (76 cells). The code was not changed by these decisions. The two stages will be run by the owner in the owner's own terminal after committing.

## 2b. Stage 1 abort and two defects found (2026-12-17, after the first Stage 1 attempt)

Stage 1 was started by the owner and stopped on an exception. The partial output is kept unchanged (`docs/results/stats-sim-raw-stage1.jsonl.partial`, 216 cell lines, written by the code with `codeSha256` `b79dd597…d0a6`). Nothing in it is used as a result. Two separate defects were found; both are fixed, neither changes the cell list or any pre-registered quantity.

### Defect 1: MCAR generator emitted a case with no attempts on either side (harness only)

- **What happened.** Cell index 218, `G3:mcar:binary:n30:r3:d0:e0p05`, replicate 8192, case 25: the engine returned `invalid_input` at `items.25` ("both sides are null") and the harness `unwrap` threw. The last completed cell was index 217; indices 214 and 215 were in flight when the run stopped.
- **Cause.** The MCAR scenario drops each attempt with probability 0.10. At r = 3 a case loses all 3 + 3 attempts with probability 1e-6. Q5 is a full outer join of scored rows, so it never returns a case with no scored attempt on either side; the generator did.
- **Fix** (`sim/dgm.ts`, harness only): after both sides are drawn, a case with no attempts on either side is skipped. The random stream is consumed before the skip, so every other case, id and draw is unchanged. `sim/mcar-regression.test.ts` replays that exact replicate; it failed before the fix with the error above and passes after.
- **Why completed results are unaffected.** The 8 completed cells re-run with the fixed code (the two MCAR cells at indices 216 and 217, and six cheap G3 cells at n = 20) are byte-identical to their lines in the partial file (`8/8 byte-identical`). The change can only act on a case with no attempts on either side, which no earlier replicate contained, or the run would have stopped earlier.
- **Coverage check** (`sim/coverage.ts`, not part of `pnpm test`): every one of the 524 cells of both stages through the real cell code at S = 4, then every replicate of the real data stream (real S, same seeds) validated by the engine's B1. Result: 524 cells, 0 failed; 4,246,000 replicates scanned (G5 and G6 are skipped by design: they build their cases from non-null sides, and their pipeline phase passed); 0 invalid replicates; 22 both-null cases omitted, all in G3.

### Defect 2: unbounded memo in `tQuantile` (engine, `src/`)

- **What happened.** The same coverage scan, run with 4 workers, was killed by the kernel OOM killer (one real kill; the process was the scan's node main thread, 6.14 GiB resident plus 0.86 GiB swapped). The WSL VM died three times while this was being investigated.
- **Cause.** `tQuantile` kept every result in a module-level `Map` keyed by `(p, df)` with no bound. `casesNeeded` iterates a fixed point on a real-valued df, so each analysis adds new keys that do not repeat across analyses. Measured retention before the fix (heap after a forced GC, 3,000 replicates, single thread): about 1.5 KB per replicate for beta scores at r = 3, about 1.3 to 2.9 KB for binary at r = 3, about 4.1 KB for binary r = 5 at n = 300; binary r = 1 about 0.03 KB (keys repeat). In production the same leak is about 1.5 KB per `analyze` call in a long-lived process.
- **Fix** (`src/distributions/t.ts`): the memo is bounded at 8192 entries and emptied when full. A miss only recomputes a deterministic value, so no output can change. A test-only size hook is exported through `internal.ts`, not the public API; `src/distributions/t-memo.test.ts` fails on the unbounded code (19,217 entries after 3,600 analyses; 43,793 after 24,576 distinct integer df) and passes with the bound.
- **Alternatives measured and rejected.** (a) Memoise integer df only: fractional-df keys repeat within one analysis (76 lookups, about 17 new keys per replicate), so this made a replicate about 1.9× slower (8.9 ms against 4.55 to 4.74 ms). (b) Delete the memo: a lookup costs 0.16 µs against 32.6 µs for a bisection, and about 77% of lookups hit. (c) A bound of 4096 was 10 to 15% slower than unbounded; 8192 about 5%.
- **Why completed results are unaffected.** The memo is a pure cache. The 8 byte-identical cells above were re-run with this fix in place, the oracle fixtures and the smoke digest `9d14b37c…6d1a` are unchanged (`pnpm --filter @driftguard/stats test`, 141 tests).
- **Post-fix retention** (same probe, S = 3,000, heap after GC): the first 750 replicates fill the bound (about 1 MB); after that the heap is flat at 11.9 to 12.7 MiB and per-interval changes are noise of ±0.5 KB per replicate in both directions, for all of: beta r = 3 at n = 20 and n = 300, binary r = 3 at n = 20 and n = 300, binary r = 5 at n = 300, binary r = 1 at n = 20, and binary r = 3 at n = 30 with the full per-replicate evaluation.
- **Coverage runs under the memory cap** (1 worker, 2 GiB cgroup cap, 512 MiB worker heap), peak RSS per group: G1G2 215 MiB (1,548,000 replicates), G3 250 MiB (2,320,000), G4 192 MiB (360,000), G5 144 MiB, G6 130 MiB, G7 188 MiB (2,000), G8 169 MiB (16,000); no RSS jump above 100 MiB in any group.
- **Whole scan with 2 workers under a 3 GiB cap** (all 524 cells, pipeline phase then scan phase, 512 MiB worker heap): 0 failed cells, 0 invalid replicates, 4,246,000 replicates, peak RSS 405 MiB (the process, both threads together), no RSS jump above 100 MiB, 2,416 s wall. The seven single-worker runs above took 5,197 s in total (2,979 + 1,681 + 450 + 74 + 13 for G1G2, G3, G4, G7, G8; the G5 and G6 runs took a few seconds each, almost all of it their pipeline phase).
- **Arithmetic check, not closed.** From the cell list in scan order, cell 75 of 524 is 750,000 cumulative replicates; with the measured retention that implies 1.22 GiB, about 5.7 times below the 7.0 GiB observed at the kill. The whole scan (4,246,000 replicates) implies 5.87 GiB, which is closer. So the observed size is consistent with the measured leak only if the scan was near its end when killed; the original log was lost in the VM crashes, so how far it had got is not known. Other possible contributors not measured: table-doubling transients of the `Map`, RSS against heap, G3 shapes in the probe (heavy, sparse, zero-variance, ceiling), and 4 threads sharing one process.

### Consequences for the run

- Stage 1 has to be started again from cell 0. The partial file records the old `codeSha256`, and the resume check refuses on a code mismatch; this is deliberate, and nothing was changed to bypass it. The cell list and its hashes are unchanged (re-checked with `sim --tier full --dry-run`): Stage 1 `de26d529…ed8b7`, Stage 2 `0d8553dd…7bb4`.
- The code must be committed before either stage is run, because `codeSha256` covers `packages/stats/src`, `packages/stats/sim` and `packages/core/src`.
- The projected times in §3 are unchanged for the fixed code except for the memo bound, which the measurements above put at a few percent on discrete-valued shapes; no new total is claimed here.

## 3. Stages

Declared now so that Stage 1 results cannot influence Stage 2. **Stage 2 runs regardless of Stage 1 outcomes.** Decision rules D1–D6 and the selection procedure are evaluated **only after both stages are complete**; the report prints SELECTION and D4 as "NOT EVALUATED" when only one stage is present.

| Stage | Cells                                                                                                | Cell count | Replicates | Cell-list SHA-256                                                  | Projected wall (4 workers) |
| ----- | ---------------------------------------------------------------------------------------------------- | ---------- | ---------- | ------------------------------------------------------------------ | -------------------------- |
| 1     | every cell with n ≤ 300, pre-registered S (G1G2 144, G3 232, G4 36, G5 4, G6 24, G8 8)               | 448        | 4,240,000  | `de26d529ee2e100960d98b7aae7772a77be4a34ca2ac270c4d85706ac7fed8b7` | **5.34 h**                 |
| 2     | n = 1,000 and 5,000 with R1/R2 (G1G2 72), plus the four G7 cells (n = 20,000) at pre-registered S    | 76         | 110,000    | `0d8553ddb2ed6fa21d5198af9db5168d01ad90638ff7fc9ab168fde57ec37bb4` | **1.92 h**                 |

Total 524 cells, projected **7.26 h** (`stats-sim-timing.txt`, line "Stage 1 + Stage 2"). The projection comes from nine timing cells at one worker; real time can differ by roughly ±10%, and WSL2 thermals matter on a laptop CPU.

**G7 placement (confirmed by the owner, §2a).** The owner's declaration named n ≤ 300 and n = 1,000/5,000 only. The four informational G7 cells (n = 20,000, the "n = 5,001–100,000" evidence) were not mentioned; I placed them in Stage 2 at their pre-registered S, because they are n > 300 and unhalved (S = 500, BCa on 200 replicates; the halving rule of hypotheses §8 covers n = 1,000 and 5,000 only). They feed no criterion. Moving them would have changed both cell-list hashes.

Counts come from `run.ts --tier full --dry-run` (`stats-run-plan-cells.txt`).

## 4. Restated MCSE of the affected cells

MCSE of a rate q is √(q(1−q)/S). Values are from the dry-run output (`stats-run-plan-cells.txt`), 4 decimals:

| Cells (stage)                                      | S      | MCSE at 0.05 | MCSE at 0.10 | MCSE at 0.50 | (0.075 − 0.05) / MCSE at 0.05 |
| -------------------------------------------------- | ------ | ------------ | ------------ | ------------ | ----------------------------- |
| n = 1,000, G1G2 (Stage 2; pre-registered S = 4,000) | 2,000  | 0.0049       | 0.0067       | 0.0112       | 5.1                           |
| n = 5,000, G1G2 (Stage 2; pre-registered S = 2,000) | 1,000  | 0.0069       | 0.0095       | 0.0158       | 3.6                           |
| n = 20,000, G7 (Stage 2; unchanged)                 | 500    | 0.0097       | 0.0134       | 0.0224       | 2.6                           |
| for reference, Stage 1 cells at S = 10,000          | 10,000 | 0.0022       | 0.0030       | 0.0050       | 11.5                          |
| for reference, S = 4,000 / 2,000 cells in Stage 1   | 4,000 / 2,000 | 0.0034 / 0.0049 | 0.0047 / 0.0067 | 0.0079 / 0.0112 | 7.3 / 5.1       |

The hypotheses file quotes 0.0049 (S = 2,000) and 0.0069 (S = 1,000) at rate 0.05; the restated values agree. At n = 5,000 the 0.075 threshold sits only 3.6 MCSE above 0.05, so (normal approximation, hand arithmetic, not a command output) a true rate of 0.05 exceeds 0.075 with probability about 2×10⁻⁴ per cell, but a method whose true margin rate is 0.065 (MCSE 0.0078 at S = 1,000) would exceed it with probability about 0.10. Cells at n = 5,000 are therefore weaker evidence for "valid" than cells at n ≤ 300; this is stated again in the report.

## 5. Resumability and provenance (what the code does)

- Each stage writes its own file: `docs/results/stats-sim-raw-stage1.jsonl` and `stats-sim-raw-stage2.jsonl` (JSON lines: a header, then one line per cell in index order).
- While running, cells are appended to `<out>.partial` as each finishes (cell line, seed list, ms). If the process is interrupted, running the same command again reads `.partial`, skips finished cells, computes the rest, and writes the final file through a `.tmp` file and an atomic rename; then it removes `.partial`. A truncated last line (a crash mid-write) is ignored.
- Resume refuses if the cell list hash or the code hash differs from the one that started the file (override only with `--force-resume`, which then has to be explained in the report).
- The final file's header records: git commit, dirty flag (plus whether the dirty files are relevant), a SHA-256 of the non-test source of `packages/stats/src`, `packages/stats/sim` and `packages/core/src`, Node and V8 versions, platform, worker count, the cell-list SHA-256, all sessions of the run (a resumed run has more than one), the number of resumed cells and the seed-collision check.
- **Determinism digest (C7).** `cellsSha256` is the SHA-256 of the cell lines only. The header contains provenance that legitimately differs between runs (worker count, sessions, resumed count), so it is excluded from the digest. An interrupted-and-resumed run and an uninterrupted run therefore give the same `cellsSha256`; this is tested on the smoke grid (`sim/stages.test.ts`, digest `9d14b37c…6d1a`, which equals the digest of the cell lines of the earlier non-resumable implementation, so the refactor changed no result).
- The owner commits the code before the full run, so that the header's `commit` identifies the code and `dirty` is false. If `dirty` is true in the header, the report says so.

## 6. Commands

```bash
# plan only, no replicates computed
pnpm --filter @driftguard/stats sim --tier full --dry-run

# Stage 1, then (regardless of its outcome) Stage 2; run again with the same arguments to resume
pnpm --filter @driftguard/stats sim --tier full --stage 1 --workers 4 --out docs/results/stats-sim-raw-stage1.jsonl --log docs/results/stats-sim-run-stage1.txt
pnpm --filter @driftguard/stats sim --tier full --stage 2 --workers 4 --out docs/results/stats-sim-raw-stage2.jsonl --log docs/results/stats-sim-run-stage2.txt

# report, only meaningful with both inputs
pnpm --filter @driftguard/stats exec tsx sim/report.ts --in docs/results/stats-sim-raw-stage1.jsonl --in docs/results/stats-sim-raw-stage2.jsonl
```

C7(b), every 20th cell with a different worker count: rerun the stage with `--stride 20 --offset 0 --workers 1 --out <other file> --verify-against <stage file>`. Use a different `--out`, never the stage file.

## 7. What this plan does not decide

- The perf run (C8) is separate and happens only after the simulation, and only when the owner confirms the machine state. Until then the power state is **unverified**.
- It does not change any criterion, threshold or decision rule of `stats-hypotheses.md`.
- It does not promise that the projection holds; the actual wall time of each stage will be recorded in its log.

## 8. 2026-12-18: post-run analysis (both stages complete)

Written after both stages finished and after the pre-registered report was run. Nothing above this section was edited, and neither was `stats-hypotheses.md`. No threshold, criterion or rule was changed. Results: `stats-results.md`.

**What happened.** Stage 1 (448 cells, 10,127 s) and Stage 2 (76 cells, 4,530 s) ran at commit `50615a2`, same `codeSha256` `3bffc70d…7b79`, 4 workers, no resume. Timing outcome: actual 4.07 h against 7.26 h projected (the §3 "±10%" was wrong by a factor of 1.78); P13 is falsified (§1 and `stats-results.md` §1d).

**Departures from a literal reading, and judgement calls, all made after seeing the output:**

1. **P1's stop condition fired.** One comparison (B-PR coverage, beta, n = 5,000, r = 5: 0.494 against 0.538) is 0.044 away, limit 0.03. The pre-registered consequence is "stop". At the owner's instruction the analysis was completed, the verdict is reported as written, and ADR 0014 does not adopt the selection while the stop stands. C4's separate stop clause did not fire.
2. **Strict against §10 on "marginal".** Hypotheses §10 (a marginal cell does not disqualify unless a neighbour also fails) and spec §7.2 ("every validity cell") differ. The pre-run code (`sim/analysis.ts`, hashed into `codeSha256`) selects under §7.2 and prints §10 as information. The report uses the strict result as the decision. Class B is the same under both (B1, N = 300); **Class A differs: B1 (N = 30) strict, Tango (N = 20) under §10.** The owner decides which reading governs; this section only records that the code fixed it before the data existed.
3. **D1–D3 numbering.** Hypotheses §8 numbers only D4–D6; "D1–D3 = method, N_MIN, m" is taken from the text in `sim/report.ts`.
4. **D4 has two readings.** As computed by the report (selected method, unguarded, n = 100, r = 3): binary 0.4105 fires, beta 0.9302 does not. With the selected Class B N_MIN of 300 applied, n = 100 is always inconclusive for both scales. Both are reported.
5. **C9 is not method-qualified in the hypotheses.** The report's aggregate is FAIL because of BCa (n = 30, K = 5); B1 passes all 24 cells. Both are reported; the criterion text is unchanged.
6. **V1b and V5 each fail in one cell** (a power-curve cell; no criterion reads either). Under the "affected results are void" rule those two cells' rates are not used. No other result is voided.
7. **V3 is per stage.** Seeds are not stored in the final files, so cross-stage distinctness was not measured; G5, G6 and the non-BCa replicates of G7 carry no seeds (`stats-results.md` §1b).
8. **C7(b) stride.** `--stride 20 --offset 0` selects every 20th cell by index within each stage (23 + 4 cells), not by a global index. This is the only way the code supports. Result: Stage 1 23/23 and Stage 2 4/4 byte-identical on 1 worker (`stats-sim-c7b-stage{1,2}.txt`); the owner approved running them on 2026-12-18.
9. **The `.partial` file kept as evidence in §2b** (`stats-sim-raw-stage1.jsonl.partial`) is not present in `docs/results/` at analysis time. I did not look for it elsewhere.
10. **New post-run scripts**, outside `packages/` so that `codeSha256` is unchanged: `stats-results-extract.mjs` (reads the raw stage files and the sim analysis helpers) and, for the post-hoc diagnosis requested after the analysis began, `stats-posthoc-p1.mjs` (standalone, no harness imports). Both are records, not maintained tools.
11. **C8 (performance)** was not run: the owner has not confirmed the machine state, so the power state stays "unverified".
