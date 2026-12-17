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
