# S1 P1 confirmation run: pre-registration (written 2026-12-18, before anything is run)

Driver SHA-256: `ba1bca956a383637627636ea5da91a766c0b545eab51b03746a9dc5cacc74109` (`docs/results/stats-p1-confirmation.mjs`)

## 1. Purpose and status

- **Status: a labelled confirmation experiment, run after P1's stop condition fired** (`stats-results.md` §3). It is not part of the pre-registered full run.
- **P1's verdict stays "falsified as written."** Nothing in this document or in its result changes that verdict.
- The run can **lift the stop** only under the rule in section 3, and only the stop. Adopting the selection (ADR 0014) remains the owner's decision.
- Nothing frozen changes: `stats-hypotheses.md`, every criterion and threshold, the decision rules and all code under `packages/` are untouched. `codeSha256` must still equal `3bffc70d…7b79`.
- Why a rerun: the post-hoc diagnosis (`stats-results.md` §9) suggests the miss is Monte Carlo noise at S = 1,000, but §9.4 says only a rerun at a larger S, decided in advance, can settle it inside the pre-registered frame. This is that rerun, with its decision rule fixed now.

## 2. Design

**Cells.** The Stage 2 cells with only `id` and `S` changed (the driver asserts every other field):

| Cell (original id) | Role | Original S | Confirmation S |
| ------------------ | ---- | ---------- | -------------- |
| `G1G2:base:beta:n5000:r5:dm1:e0p05` | focal (the P1 miss: B-PR coverage 0.494 against 0.538) | 1,000 | **7,000** |
| `G1G2:base:beta:n5000:r3:dm1:e0p05` | other beta n = 5,000 cell at that margin (original: B-PR pass 0.160, coverage 0.660) | 1,000 | **7,000** |

The binary n = 5,000 cells are not rerun. They are not P1 comparisons here, and the cost is double. r = 1 is not rerun either: P1 makes no prediction there, and B-PR equals B1 bit for bit at r = 1 (V7: 0 mismatches in 1,236,000 replicates). All 8 methods run, as in the original cells.

**Independent stream, with no change to hashed code.**

- The harness has no seed, S or cell option. `MASTER = 'stats-sim-v1'` is a hashed constant in `sim/scenarios.ts`, and `sim/run.ts` offers `--stride/--offset` only. A stride rerun of the same cell reproduces the same data byte for byte (that is C7(b)).
- **V4 cannot serve.** Its "independent seed" re-salts the BCa **bootstrap** seed over the **same data** (`sim/internal-runs.ts`). B-PR and B1 are closed-form, so V4 changes neither number.
- **Chosen (owner, 2026-12-18):** a driver in `docs/results/` that calls the unchanged `runStage` with the id suffixed `:p1confirm`. Each replicate's data seed is `SHA-256("MASTER|id|rep|data")` (`sim/dgm.ts:296-298`), so a new id gives a new stream, just as a new MASTER would.
- **Trade-off:** the driver is result-producing code outside `codeSha256`. It is therefore pinned by its own SHA-256 (above), by a git-clean check, and by a self-test against a stored Stage 1 line.
- **Rejected:** adding `--master/--cell/--S` to `sim/run.ts`. That changes `codeSha256`, so the integrity check "equals `3bffc70d…`" could not hold. It would be the "stop and report" case.

**Audit: nothing derives behaviour from the id string** (`grep` over non-test `sim/` and `src/`, 2026-12-18). Where the id is used:

- **Hash input or label only (run path):**
  - `sim/cell.ts:294` copies it into the result line.
  - `sim/cell.ts:365, 503, 569` use it as the data-seed key.
  - `sim/cell.ts:368, 506, 570` use `${id}:${rep}` as the case-id prefix (`dgm.ts:357, 395, 437`: `${prefix}:${i}`).
  - `sim/store.ts:123, 148` and `sim/runner.ts:87, 106` use it as a key or progress label.
- **Built from fields, never parsed:** `sim/scenarios.ts:86, 127, 149` build ids from fields. `scenarios.ts:188-194` sets `v4`/`bcaReps` by id match inside `fullGrid()` at build time. They become spec fields that the driver copies unchanged, and neither cell has them.
- **Calibration is from fields:** `calibrate(spec.shape, spec.scale, spec.r, target)` (`sim/cell.ts:316, 486`).
- **Engine, case ids only:** `src/input.ts:50, 126` sorts by code-unit comparison. All case ids of a replicate share the prefix, so a suffix leaves their order unchanged. `src/input.ts:74` is a duplicate check, and `src/seed.ts:20-32` hashes the ids into the BCa seed.
- **Outside the run path, equality or printing only:** `sim/run.ts:76-83`, `sim/analysis.ts:87, 111, 171`, `sim/report.ts`, `sim/coverage.ts:189`.
- **Result:** no code parses the id for group, shape, calibration or validity, so the stop condition "if anything parses it" did not fire. The driver does not re-verify this by execution. It rests on this reading, and the self-test (below) shows the original id is reproduced exactly.

**Driver self-test (before the run).** `self-test` reruns `G1G2:base:beta:n20:r5:dm1:e0p05` with its **original id and S (10,000)** through the same builder and `runStage` path, with 1 worker. It requires the cell line to be byte-identical to that cell's line in `stats-sim-raw-stage1.jsonl`. The cell has the same scale, r and Δ/δ as the focal cell. `run` refuses unless the self-test passed at the current commit and code hash. What it proves: the driver path (provenance, `runStage`, canonical JSON) reproduces a stored line. What it does not prove: that a suffixed id behaves like an unsuffixed one. That rests on the audit above and on the independence check.

**Independence check.** For both original ids, the driver computes the data seeds of replicates 0..6,999 for the original and the suffixed id, using `dataSeed` and `MASTER` themselves. It reports the overlap of the full 256-bit digests and of the 128-bit RNG states (`src/rng.ts:12-24`), and duplicates inside the new stream. It passes iff all are 0. BCa seeds are noted structurally: each is a hash over every case id, case ids are `${cellId}:${rep}:${i}`, and the new ones carry `:p1confirm:` after the cell id, which the originals never do. The original BCa seeds were not stored (results §1b), so they cannot be compared. Inside the new run, V3 (seed collisions) applies. This check runs in `dry-run`, `run` and `compare`, and the result is recorded in the compare output.

**S = 7,000.** The MCSE of a coverage or pass rate is at most √(0.25 / 7,000) = **0.00598** whatever its value (the requirement was ≤ 0.006). At the predicted values: 0.00596 (coverage 0.538), 0.00567 (coverage 0.658), 0.00504 (pass 0.231) and 0.00450 (pass 0.171). S = 6,905 would be the minimum at 0.538.

**Wall time, from measured aggregates (not a guess; not a direct measurement either).** Per-cell Stage 2 times were not persisted (`stats-results.md` §1d), so the estimate is derived:

- **Measured:** the C7(b) Stage 2 rerun (same code, 1 worker, 2 GiB cap) took **737.1 s** for four cells: two at n = 1,000 (S = 2,000) and two at n = 5,000 (S = 1,000). They were r = 1 and r = 3 cells: binary r = 1 and beta r = 1 at n = 1,000, and binary r = 1 and beta r = 3 at n = 5,000.
- **Measured:** the timing pilot's per-replicate cost ratio, n = 5,000 : n = 1,000, was (8.71 / 20) / (4.62 / 40) = **3.77**.
- **Derivation:** 4,000 t₁ + 2,000 · 3.77 t₁ = 737.1 s gives t₁ = 0.0639 s and **t₅ = 0.241 s per replicate** at n = 5,000. This is 1,687 s per cell (**28 min**).
- **Bracket:** 14 min (n = 1,000 and n = 5,000 cost the same per replicate) to 43 min (all 737 s spent on the two n = 5,000 cells). The r = 5 cell may cost more per replicate than the r = 1 and r = 3 cells in the measurement. This is not measured.
- **Run:** 2 workers, one cell each, in parallel: **about 28 min wall (bracket 14–43), about 56 CPU-min.**
- **Self-test:** about 1–2 min (an extrapolation from the pilot's n = 30 cell, not a measurement). `dry-run` and `compare`: seconds.
- **Memory:** per-cell state is O(S) scalars. Measured peak RSS for such runs was 215 MiB (1 worker) and 405 MiB (2 workers), against the 2 GiB cap (`stats-run-plan.md` §2b).

## 3. Predictions and decision rule (written before running)

All four B-PR comparisons are **binding**, as P1 is written. Rates are unrounded, guard m = 0, as in `report.ts:251-258`.

| Cell | B-PR pass rate | B-PR coverage | B1 coverage (C3 definition) |
| ---- | -------------- | ------------- | --------------------------- |
| r = 5 | 0.231 ± 0.03 | 0.538 ± 0.03 | ≥ 0.875 |
| r = 3 | 0.171 ± 0.03 | 0.658 ± 0.03 | ≥ 0.875 |

- Source of the B-PR values: hypotheses P1 and the derivation (`stats-posthoc-p1-derive.txt`). "Within" means |observed − predicted| ≤ 0.03, the converse of P1's falsifier ("more than 0.03 away").
- **B1 coverage** is `cellRates(…,'b1',0).coverage` (covered replicates over guard-passing replicates, as C3 uses it). B1 unconditional coverage and B1 pass rate are printed beside it. The 0.875 is C3's threshold, unchanged.
- **LIFTED** iff all four B-PR comparisons are within 0.03 **and** both B1 coverages are ≥ 0.875 **and** no integrity or validity check fails.
- **Otherwise STANDS.** The compare output names **every clause that fired**: `B-PR coverage`, `B-PR pass rate`, `B1 coverage below 0.875`, `voided cell / run (<reason>)`.
- **Fixed now:**
  - No rerun, no change of S and no other stream key after the data are seen.
  - A crash is resumed with the same command. Results are deterministic and independent of the worker count (C7). 1 worker is allowed if 2 run out of memory.
  - Voids caused only by provenance (a dirty tree, a driver-hash mismatch) are fixed and the same command rerun. Any other void is reported as a finding and is not rerun.

### What each outcome means

**LIFTED.**
- P1: the verdict stays "falsified as written". The stop is lifted. The focal miss did not reproduce on fresh data at S = 7,000, so the S = 1,000 value is read as a low draw. This supports the derivation, the B-PR code and the beta generator on these two cells. It does not prove them.
- Class B (B1, N_MIN 300, m 0): no longer held by P1's stop. It still goes to the owner for adoption in ADR 0014 with the items open there (strict §7.2 against §10, the §7.5 product-risk flag, C8, C9).
- Not re-tested: the binary n = 5,000 r = 5 cell, where Class B's C3 coverage is exactly 0.8750 (results §8, item 2).

**STANDS: B-PR coverage and/or B-PR pass rate.**
- P1: the miss reproduces, so "derivation or implementation wrong" stands.
- Next step (pre-registered): a **code review of B-PR** (`sim/comparators.ts`, the B-PR path) **and of the beta generator** (`sim/dgm.ts`), with a re-check of the derivation. The clause that fired points the review: coverage is two-sided and reflects the spread of T, while the pass rate is one-sided at the margin and reflects location or calibration.
- Class B: the selection is not adopted. The beta generator and the case-level aggregation are shared with B1, so B1's n = 5,000 evidence waits for the review as well.

**STANDS: B1 coverage below 0.875.**
- **How unlikely this is as noise** (hand arithmetic, normal approximation, MCSE of the true value at S = 7,000). The chance that B1's observed coverage reads below 0.875:

  | True B1 coverage | MCSE | z of 0.875 | P(read < 0.875) |
  | ---------------- | ---- | ---------- | --------------- |
  | 0.88 | 0.0039 | −1.29 | **about 10%** |
  | 0.885 | 0.0038 | −2.62 | **about 0.4%** |
  | 0.89 | 0.0037 | −4.0 | **negligible** (about 3·10⁻⁵) |

- **A B1-only STANDS with a value near 0.87 is a finding about B1's validity margin at n = 5,000 (C3).** It is **not** evidence that the B-PR derivation or the generator is wrong. It says B1's true coverage in this cell may sit close to the 0.875 line, as the original run already suggested (0.878 here at S = 1,000, 0.8750 in the binary cell).
- P1: the formal stop is not lifted, because the rule requires B1 ≥ 0.875. But no B-PR or generator code review is triggered by this clause alone. The B-PR comparisons themselves would then have held, which is what P1 predicted.
- Class B: the original C3 verdicts stay as written. The finding goes to the owner as an open item for ADR 0014: B1's validity at n = 5,000 is marginal, so the Class B selection (B1, N_MIN 300) is not adopted until the owner decides how that margin is read under §7.
- **If this clause fires together with a B-PR clause**, the review named under the B-PR clause applies, and it covers the path B1 and B-PR share (generator, case means, mean and SD, t quantile; results §9.3).

**STANDS: voided cell / run.**
- Causes: an integrity check or the self-test failing, a seed overlap, `status` other than ok, or V1b failing for a cell (a failed check voids the affected results, as in the original run).
- The run is not evaluable. P1 and Class B are unchanged and not adopted. Nothing is inferred about B-PR or B1.

### Operating characteristics (hand arithmetic, normal approximation; not command output)

- **Tolerance in MCSE:** 0.03 is 5.0 MCSE (coverage, r = 5), 5.3 (coverage, r = 3), 6.0 (pass, r = 5) and 6.7 (pass, r = 3).
- **False STANDS from the B-PR clauses** if the predictions are exactly true: below 10⁻⁶ in total (about 6·10⁻⁷, of which about 5·10⁻⁷ is the focal coverage). If the truth is the independent simulation's r = 5 values (coverage 0.5437, false pass 0.2261, `stats-posthoc-p1-sim.txt`): below 10⁻⁴.
- **Power:** if the true B-PR coverage in the focal cell were 0.494 (the original reading), the chance that the run reads below 0.508 and so reports STANDS is about 99%.
- B1's own clause is in the table above. If B1's true coverage were the independent simulation's 0.9010 (r = 5, S = 20,000), reading below 0.875 would be a roughly 7 MCSE event.

## 4. Commands

The owner commits the driver and this file first: the driver must be tracked and clean, and its SHA-256 must equal the one recorded above. **Do not commit anything between `self-test` and `compare`** (a new commit changes the recorded commit and `run` refuses). Commit the outputs after `compare`. Run from the repository root; the cap is the same for every mode.

```bash
# 0. the driver is the one recorded in this document
sha256sum docs/results/stats-p1-confirmation.mjs

# 1. plan only: cells, MCSEs, cell-list hash, independence check (no replicates)
systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 pnpm --dir packages/stats exec node --import tsx ../../docs/results/stats-p1-confirmation.mjs dry-run

# 2. self-test: original id and S, 1 worker; must print "self-test: 1 identical, 0 different" (about 1-2 min, extrapolated)
systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 pnpm --dir packages/stats exec node --import tsx ../../docs/results/stats-p1-confirmation.mjs self-test

# 3. the run: 2 cells, S = 7,000, 2 workers (about 28 min wall, bracket 14-43); rerun the same command to resume
systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 pnpm --dir packages/stats exec node --import tsx ../../docs/results/stats-p1-confirmation.mjs run --workers 2

# 4. compare with the predictions (reads the files only; seconds)
systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 pnpm --dir packages/stats exec node --import tsx ../../docs/results/stats-p1-confirmation.mjs compare
```

Outputs, all in `docs/results/`:

| File | Written by |
| ---- | ---------- |
| `stats-p1-confirmation-dryrun.txt` | `dry-run` |
| `stats-p1-confirmation-selftest.jsonl`, `-selftest.txt` | `self-test` |
| `stats-p1-confirmation-raw.jsonl`, `-run.txt` | `run` (`-run.txt` is appended on a resume) |
| `stats-p1-confirmation-compare.txt` | `compare` |

`compare` prints the integrity checks, the six numbers with their MCSE and distance from the prediction (B-PR pass and coverage, B1 coverage, for each r), then `OUTCOME: LIFTED` or `OUTCOME: STANDS` followed by every clause that fired. Its exit code is 0 only for LIFTED. The result is then appended to this file as a dated section, and nothing above that section is edited.

## 5. Integrity checks (repeated from the full run, and evaluated by `compare`)

- `codeSha256` equals `3bffc70db4dccebb383f43d159f03bb0f0220c0604117d863a12442cfe7f7b79` in the header and in every session of the self-test and of the run, and when recomputed.
- **Commit.** One commit across all sessions, with `dirtyRelevant` false. The literal "same commit as the stages" (`50615a2`) cannot hold once the driver and this file are committed. Code identity is shown instead by `codeSha256` and by `git diff --quiet 50615a2 <commit>` over `packages/stats/src`, `packages/stats/sim` and `packages/core/src` being empty. That commit also contains this file (recording the same driver hash) and the same driver blob.
- The driver is tracked and clean, and its SHA-256 equals the one recorded above.
- The self-test line is byte-identical to the Stage 1 line.
- **Cells.** Exactly the 2 planned ids. Each spec equals the Stage 2 spec apart from `id` and `S`. S = 7,000, `status` ok, and every method has `reps` = S.
- `cellListSha256` equals the planned list. `cellsSha256` agrees across the log, the header and a recomputation from the cell lines.
- 14,000 BCa seeds checked, 0 collisions.
- The independence check finds 0 overlaps and 0 duplicates. No `.partial` file is left.
- V1b: each cell's mean Δ̂ is within 3 MCSE of its target.

## 6. Result (2026-12-19)

**OUTCOME: LIFTED** (`stats-p1-confirmation-compare.txt`). No clause of section 3 fired: all four B-PR comparisons are within 0.03, both B1 coverages are at least 0.875, and every integrity and validity check is `ok`.

### 6.1 The six numbers (quoted from `stats-p1-confirmation-compare.txt`)

Fresh stream, S = 7,000 per cell. "MCSE dist." is the distance from the prediction in MCSE, as printed by `compare`.

| Cell | Quantity | Observed ± MCSE | Predicted | Diff | MCSE dist. | Verdict |
| ---- | -------- | --------------- | --------- | ---- | ---------- | ------- |
| r = 5 | B-PR pass rate | 0.2361 ± 0.0051 | 0.231 | +0.0051 | 1.0131 | within 0.03 |
| r = 5 | B-PR coverage | 0.5294 ± 0.0060 | 0.538 | −0.0086 | 1.4368 | within 0.03 |
| r = 5 | B1 coverage (guard m = 0) | 0.8966 ± 0.0036 | ≥ 0.875 | | | ok |
| r = 3 | B-PR pass rate | 0.1680 ± 0.0045 | 0.171 | −0.0030 | 0.6714 | within 0.03 |
| r = 3 | B-PR coverage | 0.6621 ± 0.0057 | 0.658 | +0.0041 | 0.7328 | within 0.03 |
| r = 3 | B1 coverage (guard m = 0) | 0.9043 ± 0.0035 | ≥ 0.875 | | | ok |

Printed beside the B1 coverages: B1 unconditional coverage 0.8966 (r = 5) and 0.9043 (r = 3); B1 pass rate 0.0523 and 0.0469.

### 6.2 Run facts

- **Commit and code identity:** one commit across all sessions, `8790e41`. `codeSha256` is `3bffc70d…7b79` in both headers and in every session, `dirtyRelevant` false throughout (`dirty` is true: files outside the hashed directories). The hashed directories are identical between `50615a2` and `8790e41`. The driver in that commit has the recorded SHA-256, and this file in that commit records the same hash.
- **Self-test:** `self-test: 1 identical, 0 different` (cell `G1G2:base:beta:n20:r5:dm1:e0p05`, S = 10,000, original id), 17.1 s against the 1–2 min extrapolation in section 2.
- **Seeds:** 14,000 checked (2 × S), **0 collisions**. Independence check: overlap 0 of 7,000 (256-bit digest) and 0 (128-bit RNG state) for each cell, 0 duplicates inside the new stream.
- **Cells:** exactly the 2 planned ids; each spec equals the Stage 2 spec apart from `id` and `S`; every method has reps = S; `cellListSha256` and `cellsSha256` (`a4554db1…`) agree; no `.partial` file left. V1b: mean Δ̂ within 3 MCSE of target in both cells (z 0.09 for r = 5, 0.62 for r = 3).
- **Run:** 2 workers, 2 cells computed, 0 resumed. **Wall 1,690.9 s (about 1,691 s, 28.2 min) against the 28-minute estimate** (bracket 14–43 min). Per-cell times 1,690.8 s and 1,672.5 s (the log line is labelled "ms per cell" but prints seconds). The estimate of 1,687 s per cell in section 2 was within 0.5% of the slower cell (hand arithmetic, not a command output).
- **Outputs** are committed in `5ff31d5`.

### 6.3 What LIFTED means, and what it does not

- **P1 stays "falsified as written."** Its verdict is unchanged by this run, as section 1 said it would be.
- **The stop is lifted.** The focal miss (B-PR coverage 0.494 at S = 1,000) did not reproduce on fresh data at S = 7,000 (0.5294 ± 0.0060, 1.4368 MCSE below the derived 0.538). It is read as a low draw. The original 0.494 is not pooled with the fresh value: it was flagged because it looked extreme, so pooling it would bias the estimate.
- **It supports, and does not prove,** the derivation, the B-PR code and the beta generator on these two cells (beta, n = 5,000, r = 5 and r = 3, the `dm1` cells). The B1 coverages of 0.8966 and 0.9043 are the same kind of support for B1 there.
- **Class B (B1, N_MIN 300, m 0)** is no longer held by P1's stop. It is **not adopted**: the owner's decisions stay open in ADR 0014 (strict §7.2 against §10 for Class A, the §7.5 product-risk flag, C8, C9, the binary cell below, `CLASS_CONFIG` and the spec §7.6 amendment).
- **Not re-tested:** the binary n = 5,000, r = 5 cell, where Class B's C3 coverage is exactly 0.8750 (results §8, item 2). A separate pre-registration is a candidate for it.
- Nothing frozen was changed: `stats-hypotheses.md`, every criterion and threshold, and all code under `packages/` are untouched by this run and by this section.
