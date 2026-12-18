# S1 full simulation: results (analysed 2026-12-18)

Status: **results of the pre-registered analysis.** Criteria, thresholds and decision rules are those of `stats-hypotheses.md` (frozen, unedited) and `docs/STATS_SPEC.md` §7, applied unchanged. Anything that departs from a literal reading is named in the dated section "2026-12-18: post-run analysis" of `stats-run-plan.md`. Section 9 is a **post-hoc** diagnosis, kept apart from everything above it; it changes no verdict.

Every number below comes from a command whose output is in this directory:

| File | Produced by |
| ---- | ----------- |
| `stats-sim-raw-stage1.jsonl`, `stats-sim-raw-stage2.jsonl`, `stats-sim-run-stage{1,2}.txt` | the two stages (`stats-run-plan.md` §6) |
| `stats-sim-report.txt` | `sim/report.ts` on both stage files (the pre-registered report) |
| `stats-results-integrity.txt` | `stats-results-extract.mjs integrity` |
| `stats-results-extract.txt` | `stats-results-extract.mjs analysis` (worst cells, MCSEs, strict-vs-§10 selection, D4, blockers) |
| `stats-sim-c7a-w1.txt`, `stats-sim-c7a-w4.txt`, `stats-sim-c7b-stage{1,2}.txt` | C7 |
| `stats-posthoc-p1-{derive,sim,pattern}.txt` | `stats-posthoc-p1.mjs` (section 9 only) |

MCSE = binomial Monte Carlo standard error √(q(1−q)/S) of the cell's own S. "Marginal" = within 2 MCSE of a threshold (hypotheses §5), reported whether or not the criterion is violated.

## 0. Summary

- **Integrity holds.** Both stage files are complete, the executed cells equal the pre-registered lists, both stages ran the same code (`codeSha256` `3bffc70d…7b79`, which is also the hash of the tree today) at commit `50615a2`. No cell is partial.
- **Stop condition fired: P1 is falsified as written** (one comparison, B-PR coverage 0.494 against 0.538 at beta, n = 5,000, r = 5; 0.044 away, limit 0.03). The pre-registered consequence is "derivation or implementation wrong: stop". C4's own stop clause did **not** fire. The post-hoc diagnosis is in section 9. The decision below is therefore reported, **not adopted** (ADR 0014).
- **What the rules select (strict reading of spec §7, the one implemented before the run).** Class A (binary, r = 1): **B1, N_MIN = 30, m = 0.** Class B (everything else): **B1, N_MIN = 300, m = 0**, which triggers the §7.5 product-risk flag (N_MIN > 200: suites of 30 to 299 cases can never be gated). Class A depends on the reading of "marginal" (section 5.2); Class B does not.
- **Harness checks V1b and V5 each fail in one cell**, both power-curve cells that no criterion reads. **C9 fails as aggregated** (BCa at n = 30, K = 5); the selected method B1 passes all 24 G6 cells. **C8 is not assessed**; C7 passes (a and b).
- **Falsified predictions:** P1 (as written), P13 (twice: projection and outcome), and the N_MIN clause of P3. The A/A predictions P4 and P5 held (with one note on P4 at n = 30).

## 1. Integrity

(`stats-results-integrity.txt`; same facts re-derived by independent probes before the script was written.)

**(a) What `cellsSha256` covers.** `cellsSha256` is the SHA-256 of the **result lines**: each cell's canonical JSON `CellResult` (its `spec`, calibration, and every counter), joined by `\n` with a trailing `\n` (`runner.ts` `digestOf`; the header and provenance are outside it). The dry-run hash is `cellListSha256`, the SHA-256 of the canonical JSON of the **planned `CellSpec` list** (inputs only). They are hashes of different objects, so they cannot be equal, and they are not.

| | Stage 1 | Stage 2 |
| --- | --- | --- |
| `cellListSha256` in the header | `de26d529…ed8b7` | `0d8553dd…7bb4` |
| the same, rebuilt from the `spec` embedded in every result line | identical | identical |
| the same, rebuilt from `stageGrid(stage)` in today's code | identical | identical |
| present in the pre-run record `stats-run-plan-cells.txt` | yes | yes |
| `cellsSha256` in log, in header, and recomputed from the cell lines | `df9302ad…d4d2`, all equal | `85f1d884…c409`, all equal |

Cell by cell, the executed spec equals the planned spec at the same index (0 differences, both stages) and `S` equals `spec.S`. Stage 1: 0 of 448 cells have an S different from the pre-registered S. Stage 2: 72 of 76 differ, exactly the 72 G1G2 cells at n = 1,000 (S 4,000 → 2,000) and 5,000 (2,000 → 1,000) that R1 halves; the four G7 cells keep S = 500.

**(b) Replicates against seeds.** The planned replicates are the sum of S (4,240,000 and 110,000, both found in the files). "Seeds checked" counts **BCa seeds only**: `runStandard` records one per replicate that ran BCa; the G5 and G6 runners record none; G7 runs BCa on 200 of its 500 replicates (`bcaReps`).

| Stage | Replicates | Not seed-recorded | Seeds checked |
| --- | --- | --- | --- |
| 1 | 4,240,000 | G5 8,000 + G6 96,000 = 104,000 | **4,136,000** (G1G2 1,440,000; G3 2,320,000; G4 360,000; G8 16,000) |
| 2 | 110,000 | G7 4 cells × (500 − 200) = **1,200** | **108,800** (G1G2 108,000; G7 800) |

Both seed counts match the header and the log exactly. Consequence worth stating: **V3's whole-run distinctness is checked per stage, not across stages** (seeds are not stored in the final files), and G5/G6 and the non-BCa part of G7 are not covered by it. Cell ids differ between stages, and the id enters the seed hash, so a cross-stage collision is a birthday-bound event, but it was not measured.

**(c) Cells.** 448 + 76 = 524 unique ids, equal to the 524 cells of the pre-registered grid (0 missing, 0 extra, 0 infeasible). Both stages: the same `codeSha256`, the same commit, node v26.15.0, 4 workers, `resumedCells` 0, one session, no `.partial` left. A structural completeness check (every method present, `reps` equal to S or to `bcaReps`, verdict counts summing to `reps` for every guard m, G5/G6/G8/V4 counters equal to S) found 0 partial cells. Stage 1 recorded `dirty: false`; Stage 2 `dirty: true` with `dirtyRelevant: false`, i.e. untracked files outside `packages/stats/src`, `packages/stats/sim` and `packages/core/src` (the Stage 1 outputs, most likely).

**(d) Timing, outcome for P13.** Stage 1 took 10,127.3 s (2.81 h) against 5.34 h projected (actual/projected 0.53). Stage 2 took 4,529.6 s (1.26 h) against 1.92 h (0.66). Total 4.07 h against 7.26 h (0.56; the projection was 1.78 times too high, so the "±10%" of run plan §3 was wrong). Per-cell times were not persisted, so the cause is not established. **P13 is falsified**: its falsifier (projection outside 0.5–6 h) was met by the pilot (8.92 h at the pre-registered S), and the realised time with R1 applied, 4.07 h, is also outside the point prediction of 1–3 h.

## 2. Harness validity checks (V1–V7)

| ID | Result | Verdict |
| -- | ------ | ------- |
| V1a | calibration vs arithmetic §5: worst |diff| 0.0005 (reference printed to 3 decimals, so the achievable tolerance is 5e-4, not the pre-registered 1e-6; already disclosed in ADR 0014) | PASS at 5e-4 |
| V1b | mean Δ̂ within 3 MCSE of the target in every non-mcar cell: 467/468. The exception is `G1G2:base:binary:n5000:r3:dm1p5` (S = 1,000, mean Δ̂ −0.074466 against −0.075, z = 3.34). 1.26 exceedances at 3 SE are expected by chance in 468 cells. Used by a criterion: no | **FAIL (1 cell)** |
| V2 | not computed by the report; asserted by tests (`sim.test.ts`) and by `internal-runs.ts` being the only internal-seed user | not re-measured here |
| V3 | seeds and resample fingerprints distinct inside every cell; no collisions inside either stage (4,136,000 and 108,800 checked); not checked across stages | PASS (per stage) |
| V4 | production vs independent seed, 3 cells, S = 10,000: pass-rate differences 0.0002, 0.0007, 0.0003 (limits 0.0059–0.0072); fail rates agree; verdict disagreement 1.23%, 0.92%, 0.71% | PASS |
| V5 | lag-1 autocorrelation within 4/√S: 991/992. The exception is the pass indicator of `G1G2:base:binary:n100:r3:dm2:e0p05`: 13 pass events in 10,000 replicates and **one adjacent pair** of events, so the statistic is 1/13 = 0.0757 against a bound of 0.0400. Used by a criterion: no | **FAIL (1 indicator)** |
| V6 | batch-variance / binomial-variance 0.994 over 593 cell-indicators (accept 0.9–1.1) | PASS |
| V7 | B-PR = B1 bit for bit at r = 1: 1,236,000 replicates, 0 mismatches; B0 verdict = (Δ̂ > −δ): 4,228,000, 0; swap mirror 2,028 checks, 0 failures, max error 7.6e-15; permutation 2,028 checks, 0 failures; 0 non-finite intervals | PASS |

Rule applied: a failed check voids the affected results. The affected cells are power-curve cells (Δ/δ = −1.5 and −2) which feed only the descriptive power curves; no C or D reads them. Those two cells' rates are therefore not used. No other result is voided.

## 3. Stop conditions

- **P1 (hypotheses §6): FALSIFIED as written.** One of 24 comparisons at n ≥ 300 is more than 0.03 from its prediction: B-PR coverage 0.4940 ± 0.0158 against 0.538 (beta, n = 5,000, r = 5, S = 1,000), a difference of 0.0440 (2.8 MCSE). The other 23 are within 0.024 (all S = 10,000 cells within 0.0091). Pre-registered consequence: "derivation or implementation wrong: **stop**". The owner asked for the analysis to continue and for a post-hoc diagnosis (section 9); this file reports the verdict as written and the ADR does not adopt the selection while the stop stands.
- **C4's stop clause did not fire.** C4 passes (section 4), so the harness is not suspect under C4's own definition.

## 4. Criteria C1–C10

Selected = the method the strict procedure selects for the class at its (N, m). Worst cell = the cell of the class with n ≥ N that is closest to or beyond the threshold. Full list in `stats-results-extract.txt`.

| ID | Number | MCSE | Verdict |
| -- | ------ | ---- | ------- |
| C1 | **Class A, B1 (N 30, m 0), 64 cells:** worst P(pass) 0.0708 (`G3:zv50:binary:n30:r1`, Δ = −δ), worst P(fail) 0.0562. **Class B, B1 (N 300, m 0), 82 cells:** worst P(pass) 0.0699 (`G3:zv80:beta:n300:r3`), worst P(fail) 0.0630 (`G1G2:base:binary:n5000:r5`). Limit 0.075 | 0.0026, 0.0023; 0.0025, 0.0077 | PASS. Marginal (headroom 1.6, 2.0, 1.6 MCSE) |
| C2 | A: worst A/A P(fail) 0.0194 (`G3:het-lo:binary:n30:r1`); B: 0.0038 (`G4:base:binary:n300:r3:e0p02`). Limit 0.05 | 0.0014; 0.0006 | PASS |
| C3 | A: min coverage 0.8888, max upper miss 0.0564, max lower miss 0.0713 (`G3:ceil:binary:n30:r1`, marginal 1.4 MCSE). B: min coverage **0.8750** (`G1G2:base:binary:n5000:r5`, Δ = −δ: exactly at the 0.875 threshold), max upper miss 0.0650, max lower miss 0.0699. Unconditional coverage beside it: A min 0.8707 (`G3:zv80:binary:n30:r1`, below 0.875 because the guard removes degenerate replicates; not the criterion), B min 0.8750 | 0.0031, 0.0023, 0.0026; 0.0105, 0.0078, 0.0025 | PASS (strict); the Class B pass rests on a cell at the threshold (BCa has 0.8740 in the same cell and fails) |
| C4 | 16 cells (Class B, Δ = −δ, n ≥ 100, r ∈ {3, 5}): B0 P(pass) min 0.4760 (> 0.40); B-PR P(pass) min 0.1590 (> 0.075); B-PR coverage max 0.6633 (< 0.75); B-PR = B1 bit for bit at r = 1 in 1,236,000 replicates | 0.0158; 0.0116; 0.0047 | PASS |
| C5 | 20/20 cells within ±0.10; max \|simulated − Φ(δ√n/σ_d − t)\| 0.0195 (binary r = 3, 5, n = 30) | ≤ 0.0050 | PASS |
| C5b | share with `nNeededConservative` ≥ `nNeeded`: 0.750–0.814 over 10 cells; minimum **0.7502** (7,502/10,000, beta r = 3, n = 100), 0.05 MCSE above 0.75. Point version 0.48–0.56 (predicted ≈ 0.50) | 0.0039–0.0043 | PASS by point estimate; the minimum is marginal |
| C6 | 6/6 beta cells with realised ρ ≥ 0.5: B1 − B2 from 0.0020 (r = 5, n = 300, both ≈ 1; needs > 0.0013) to 0.4143; the other five from 0.0104 to 0.4143 | needs > 0.0013 to 0.0141 | PASS (the n = 300, r ≥ 3 cells sit at the ceiling, so they test little) |
| C7 | (a) smoke tier, 1 worker and 4 workers: both `9d14b37c…6d1a` (`stats-sim-c7a-w*.txt`; same value as recorded before the run). (b) every 20th cell rerun with 1 worker: 23/23 (Stage 1) and 4/4 (Stage 2) byte-identical (4.1) | n/a | **PASS** (a and b) |
| C8 | performance budget (spec §14) | n/a | **NOT ASSESSED**: needs the owner to confirm the machine state; power state "unverified" |
| C9 | G6 (24 cells, S = 4,000), Holm and Bonferroni fallback. **B1:** 0 cells above 0.075; worst all-at-margin any-fail 0.0517, worst one-at-margin overall pass 0.0560. **BCa:** 2 cells above 0.075, both at n = 30, K = 5: any-fail 0.0783 (ρ = 0) and 0.0813 (ρ = 0.8); worst overall pass 0.0578. Unadjusted any-fail for K = 5: 0.211–0.261 (predicted above 0.075) | 0.0035; 0.0036; 0.0043 | **FAIL as aggregated in the report** (BCa); **PASS for B1**. The criterion text names no method (4.2) |
| C10 | G8, 8 cells: max \|rate(B = 4,000) − rate(B = 20,000)\| 0.0050 for P(pass), 0.0020 for P(fail) (limit 0.01); verdict flip rate 0.3–1.6% | ≤ 0.0028 (paired difference, bound √(flip/S)) | PASS |

### 4.1 C7(b)

Every 20th cell of each stage by index (`--stride 20 --offset 0`), rerun with **1 worker** (the stages used 4) under a 2 GiB cgroup cap, compared byte for byte with the stage files by cell id (`stats-sim-c7b-stage{1,2}.txt`):

- Stage 1: 23 cells, `verify-against: 23 identical, 0 different` (1,991.6 s).
- Stage 2: 4 cells, `verify-against: 4 identical, 0 different` (737.1 s).

Same `codeSha256` and commit as the stages (`dirty: true`, `dirtyRelevant: false`: untracked files outside the hashed directories). The stride is per-stage index, not a global index by cell id; the criterion text says "by cell id". 27 of 524 cells (5.2%) were re-checked.

### 4.2 C9 and the selected method

The criterion says "with Holm (and with the Bonferroni fallback)" and does not name a method; the report aggregates over both candidates. BCa fails it at n = 30, where its single-item margin P(pass) at n = 20–30 is 0.054–0.069 against B1's 0.047–0.057 (power-curve table in `stats-sim-report.txt`). B1 passes all 24 cells. The G6 cells at n = 30 and 100 are below the Class B N_MIN of 300 that the selection implies, so production would not gate them.

## 5. Selection and decision rules D1–D6

D1–D3 (method, N_MIN, m per class) are labelled in `sim/report.ts`; hypotheses §8 numbers only D4–D6.

### 5.1 Strict reading (spec §7: valid iff C1–C3 hold in **every** validity cell with n ≥ N)

| Class | Method | Smallest valid (N, m) | Pilot power at that pair |
| ----- | ------ | --------------------- | ------------------------ |
| A | B1 | (30, 0) | 0.2508 ± 0.0024 |
| A | BCa | (100, 0) | 0.2011 ± 0.0021 |
| A | Tango | (20, 0) | 0.2508 ± 0.0024 |
| B | B1 | (300, 0) | 0.3103 ± 0.0004 |
| B | BCa | none (one marginal violation: coverage 0.8740 in `G1G2:base:binary:n5000:r5:dm1`) | n/a |

Class A: BCa loses by 0.0497 (tie margin 0.0064). B1 and Tango differ by 0.00003 (tie margin 0.0068), so the simplicity order B1 > BCa > Tango decides for B1. Sign-flip is not selectable (no interval, C3).

### 5.2 Hypotheses-§10 reading (informational; implemented in the report as "informational", not as the selection)

§10 says a marginal violation does not disqualify a method unless it also fails in a neighbouring cell of the same shape. Under that reading:
- **Class B: unchanged.** B1 (300, 0) and BCa (300, 0) both qualify with powers 0.3103 and 0.3102 (tie margin 0.0011), so B1 wins.
- **Class A: the winner changes.** B1's smallest lenient pair becomes (20, 10) with pilot power 0.2358 ± 0.0023; Tango (20, 0) has 0.2508. The difference 0.0149 exceeds the tie margin 0.0066, so **Tango wins at N_MIN = 20.**

Spec §7.2 ("every validity cell") and hypotheses §10 point different ways. The pre-run code applied §7.2 for the selection and printed §10 as information; the strict result is the one reported as the decision, because it was fixed before any data existed. The owner decides whether it stands.

### 5.3 What blocks smaller N (strict, `stats-results-extract.txt`)

- **Class B, B1.** N = 20: 34 violations in 15 cells (ceil 4, zv50 3, zv80 6, sparse 2). N = 30: 18 violations in 8 cells. **N = 100: 4 violations in 2 cells, both zv80 at Δ = −δ** (80% of cases deterministic): binary C1-pass 0.0846 and C3-lower 0.0846, beta 0.0856 and 0.0856, where the MCSE is 0.0028 (3.4 MCSE above the threshold, not marginal). The guard m does not help: m = 5, 10 and 20 leave 4, 2 and 2 violations at N = 100.
- **Class A, B1.** N = 20: 4 violations in 2 cells (`ceil` and `zv80`, n = 20, r = 1; C3-lower 0.096 and 0.100). Tango has 0 violations in 84 cells at N = 20.
- **Class B, BCa.** N = 300: 1 violation (the marginal cell above). N = 100: 6 violations in 3 cells (two zv80 and the same marginal cell).

### 5.4 Decision rules

| Rule | Reads | Number | Outcome |
| ---- | ----- | ------ | ------- |
| **D1** method | strict §7 | A: B1. B: B1 | A: B1 (§10 reading: Tango). B: B1 under both readings. P12 (B1 wins Class B) held |
| **D2** N_MIN | strict §7 | A: 30. B: 300 | **§7.5 flag for Class B: N_MIN 300 > 200, so suites of 30–299 cases are never gated** (and for A, 20–29 are not, though Tango is valid at 20). The class A figure is 30 under the strict reading, 20 under §10 |
| **D3** m | strict §7 | 0 in both classes | m never helps: at B1 N = 100 it leaves the zv80 violations |
| **D4** δ certifiability | A/A P(pass) at δ = 0.05, n = 100, r = 3 | binary **0.4105 ± 0.0049** (B1; BCa 0.4171); beta 0.9302 ± 0.0025 | **Fires for binary** (below 0.50). Smallest δ in {0.02, 0.03, 0.05, 0.10} reaching 0.50 at n = 100: **0.10** (B1 0.8739). Does not fire for beta (smallest δ reaching 0.50 there is 0.03: 0.588). Under the guard the selected Class B method applies (N_MIN = 300), n = 100 is always inconclusive for both scales; at n = 300, binary δ = 0.05 reaches 0.7931. δ is not re-tuned |
| **D5** B | C10 | max 0.0050 | **Not triggered**; B stays 4,000. BCa is not selected anyway |
| **D6** Holm over BCa | fallback share, p-value finiteness | BCa fallback families ≤ 0.3% at n ≥ 100 (B1: 0); max 1.0% at n = 30; 0 non-finite intervals | **Not triggered** (limit 5%). B1 is selected, so closed-form p-values with Holm are the production multiplicity rule. The report does not count non-finite p-values separately; unavailable ones enter the fallback share |

## 6. Predictions P1–P13

| # | Outcome | Evidence |
| - | ------- | -------- |
| P1 | **FALSIFIED as written** (one comparison; see §3, §9) | beta n = 5,000 r = 5: coverage 0.494 against 0.538, 0.044 away; the other 23 within 0.024 |
| P2 | held | B0 false pass 0.476–0.508 in all 16 r ∈ {3, 5} cells and 0.457–0.506 in the 8 r = 1 cells (n ≥ 100), none outside 0.45–0.55 |
| P3 | **first clause held; N_MIN clause FALSIFIED** | B1 fails C1 or C3 at n = 20 in skewed shapes (class B: ceil 4, zv50 3, zv80 6, sparse 2 cells; BCa in 11 shapes). Predicted Class B N_MIN in {30, 100}, m in {0, 5}: observed **300** and 0. Its stated falsifier (B1 meets C1–C3 at n = 20 everywhere) was not met |
| P4 | held | B1 A/A P(pass) 0.208 at n = 100 (falsified if ≥ 0.40); 0.123 / 0.208 / 0.422 / 0.831 at n = 30 / 100 / 300 / 1,000 against 0.107 / 0.205 / 0.420 / 0.840. n = 30 is 0.016 above (4.8 MCSE): normal approximation least accurate there (hypotheses §10), outside the falsifier |
| P5 | held | binary 0.4105 (falsified if ≥ 0.50), beta 0.9302 (falsified if < 0.50) |
| P6 | held | sign-flip P(pass) at Δ = −δ is above 0.075 in zero-heavy cells at small n (zv80: 0.167, 0.137, 0.083 at n = 20, 30, 100; ceil r = 3 n = 20: 0.090); at n = 300 it is 0.052–0.070 in all these cells |
| P7 | no falsifier; reported | Tango 0.116 / 0.209 / 0.427 against B1 0.123 / 0.208 / 0.422 at n = 30 / 100 / 300. At n = 30 Tango is **more** conservative, the opposite of the suggestion; it is valid at N = 20, B1 is not |
| P8 | held (first clause); second clause **partly** | BCa and B1 differ by ≤ 0.0010 at n = 5,000 (3 MCSE 0.026–0.033). BCa differs from percentile mostly in zv80 (mean 0.021) and zv50/ceil (0.010, 0.009); sparse (0.004) and heavy (0.003) barely differ |
| P9 | not falsified; point values slightly missed | independent-seed disagreement at B = 4,000: margin cells 1.23% and 0.92% (predicted ≈ 0.8%), A/A 0.71% (≤ 1.4%); G8 (4,000 against 20,000) 0.3–1.6%, with 1.45–1.60% in three A/A cells (above the ≤ 1.4% guess, within about 1 MCSE of it). Falsifier (> 3% at n ≥ 100, or C10 fails) not met |
| P10 | not falsified; point value hit for binary only | variance ratio at the margin 4.14–4.84 binary, 3.01–3.24 beta (predicted ≈ 4.9; range 2.5–8). A/A pass: 6.45 binary, 3.20 beta. No MCSE for the ratio (only first two moments are stored) |
| P11 | held | BCa fallback share ≤ 0.3% at n ≥ 100, up to 1.0% at n = 30 (K = 5, ρ = 0.8) |
| P12 | held | B1 wins Class B (and Class A under the strict reading) |
| P13 | **FALSIFIED** | §1(d) |

## 7. Not assessed and limits

- **C8** not assessed. **V2** not re-measured here. **V3** per stage only.
- The two voided cells (V1b, V5) are power-curve cells; no verdict depends on them.
- Cells at n = 5,000 have S = 1,000: a rate of 0.05 has MCSE 0.0069, so the 0.075 threshold is 3.6 MCSE away. The highest margin pass rates at n = 5,000 are B1 0.062 (binary r = 5) and 0.065 (beta r = 5), BCa 0.063 and 0.064: none above 0.075, all within 1.7 MCSE of it.
- All limits of hypotheses §10 stand: the mechanisms are my assumptions; clustered cases, ordinal scales and informative missingness are not simulated; sizes between grid points are interpolated.
- Class B's N_MIN of 300 is set by one stress shape (zv80). That is the rule's result; it is a statement about the grid, not a measured property of real suites (OQ13).

## 8. Things that surprised me

1. **Class A's winner depends on one word in the pre-registration.** Strict §7.2 gives B1 at N = 30; §10's neighbour reading gives Tango at N = 20. Under §10, B1's smallest valid pair moves to (20, 10), whose guard costs power (0.2358), so the tie with Tango (0.2508) disappears and Tango wins.
2. **B1's validity at N = 300 hangs on a cell sitting exactly on a threshold** (coverage 0.8750 at S = 1,000), the same cell in which BCa (0.8740) is disqualified, by one replicate in 1,000. Under the strict rule that cell is the only reason BCa does not tie with B1 in Class B.
3. **N_MIN = 300 for Class B comes from 80%-deterministic suites** (zv80) at n = 100, and no m helps. The rule, applied as written, makes pilot-size suites ungateable.
4. **The timing projection was 1.8 times too high.**
5. **Two harness checks each failed in a single cell that no criterion reads**, each at about the rate chance predicts (V1b 1.26 expected; V5's one adjacent pair among 13 events).
6. **P1's one miss is a single cell** (section 9 shows it is not part of a pattern).

## 9. POST HOC diagnosis of the P1 miss (requested by the owner; not pre-registered; changes no verdict)

Everything here was done after the pre-registered analysis and after seeing it. It uses `stats-posthoc-p1.mjs`, which imports nothing from `packages/` (own Φ, own t quantile, own RNG, generator and quadrature). It does not change P1's verdict, the selection, or any other result.

### 9.1 Which number looks right: 0.538 (derivation) and an independent simulation

- **Derivation** (`stats-posthoc-p1-derive.txt`). B-PR is B1 with the half-width divided by √r (spec §6, with Σ r_i = n·r when every case has r repeats). With T = (Δ̂ − Δ)/(s/√n), coverage is P(|T| ≤ t/√r) ≈ 2Φ(t/√r) − 1, and the false pass at the margin is ≈ 1 − Φ(t/√r). Nothing about the score distribution enters. At n = 5,000, r = 5 (t = 1.64516): coverage **0.5381**, false pass **0.2309**. At n = 300: 0.5394 and 0.2303. The pre-registered 0.538 and 0.231 (and 0.658 and 0.171 for r = 3) are correct to three decimals.
- **Independent simulation** (`stats-posthoc-p1-sim.txt`): beta scores with the base mechanism written from the hypotheses text, n = 5,000, r = 5, S = 20,000, seed 20261218, nothing shared with the harness. B-PR coverage **0.5437 ± 0.0035** (0.0055 above the derivation, 1.6 MCSE); false pass **0.2261 ± 0.0030** (−0.0049, 1.6 MCSE); B1 coverage 0.9010 ± 0.0021; B1 false pass and false fail 0.0488 and 0.0503 (nominal 0.05).
- **So 0.538 looks right and the harness cell value 0.494 looks like a low draw**: it is 2.8 MCSE below the derivation and 3.1 below the independent simulation. Its S is 1,000. Normal-approximation arithmetic (not a command output): the 0.03 limit is 1.9 MCSE for coverage and 2.5 MCSE for pass rates at S = 1,000, so under a correct harness the chance that at least one of the 24 P1 comparisons exceeds 0.03 is about 25% (about 0.28 expected breaches at n = 5,000 plus about 0.03 at n = 1,000).

### 9.2 Isolated or a pattern (`stats-posthoc-p1-pattern.txt`)

All 108 B-PR coverage comparisons at n ≥ 300 (6 Δ/δ × 2 scales × r ∈ {1, 3, 5} × n ∈ {300, 1,000, 5,000}), each against the re-derived value, z-scored with the binomial MCSE:

- Overall: mean z 0.07, Stouffer Z 0.69, SD of z 1.09; **6 comparisons beyond |z| = 2, 4.9 expected**. No sign pattern by r, scale or n: mean z by (n, r) ranges from −0.49 to +0.44, and every group's Stouffer Z lies within ±1.9.
- The focal cell is the second most extreme (z −2.80); the most extreme is binary, r = 3, n = 1,000, Δ/δ = −1.5 (z −2.94). The other five Δ/δ values of the same (beta, r = 5, n = 5,000) group have z between −0.32 and +2.40.
- Margin false pass at r ∈ {3, 5} (12 comparisons): mean z 0.25, SD 0.77, none beyond 2. B-PR at r = 1 (which equals B1) is in line with 0.90 (mean z −0.03 binary, −0.21 beta).
- Two observations I did not predict: B1's coverage at r = 5 has an SD of z of 1.22 with 4 of 36 comparisons beyond |z| = 2 (1.6 expected), with mixed signs (−2.64, −2.32, +2.31, +2.85). That is mild excess spread, not bias (mean z 0.03), and I looked at many cuts, so I do not claim it. The pre-registered V6 (batch variance 0.994) does not show one.

**Reading: the P1 miss is one cell of a table that otherwise behaves like noise; it is not a pattern across r, scale, n or Δ/δ.**

### 9.3 What B1 shares with B-PR, and whether the miss could reach B1

`sim/comparators.ts` builds B-PR from the **same** B1 item: `estimate`, `sdDiff` and `nPaired` come from the public `analyze(..., { method: 'b1' })` call on the same replicate (lines 132–137); B-PR only replaces the standard error `s/√n` by `s/√Σr_i` (lines 181–214) and reuses `tQuantile`. Shared, therefore: the generator and its RNG stream, the case-level aggregation (mean of the case's ok attempts, `nRepeats`), the paired difference d_i, the mean and the SD, the t quantile, and the verdict rule. Different: only the SE divisor.

Consequences, stated as they follow from this:
- Within one cell, B-PR covers iff |T| ≤ t/√r and B1 covers iff |T| ≤ t, on the same T. **A defect in the generator, the case means or the repeat handling would move both.** The evidence against such a defect is B1's own coverage: across the same 108 rows mean z 0.11 (Stouffer 1.10), and 0.9010 ± 0.0021 in the independent simulation.
- The focal cell is not clean for B1 either: B1 coverage 0.878 there (z −2.32), and the correlation between the B-PR z and the B1 z across the 108 rows is 0.70, as expected from shared draws. So the miss is a draw of T in that cell that both methods inherit. **B1's pass in the n = 5,000, r = 5 cells therefore carries the same low draw** (the Class B coverage of exactly 0.8750 in the binary cell is the same kind of event, and it is the cell that decides BCa against B1 in the strict selection, §8 item 2).
- What the miss cannot reach: B-PR's SE factor (√r) exists only in B-PR. Nothing else of B-PR is used by B1, BCa or Tango.

### 9.4 What this does and does not settle

Does not change: P1 is falsified as written, the stop condition stands, the ADR does not adopt the selection. Supports (does not prove): the derivation and the harness's generator and aggregation are right, and the miss is Monte Carlo noise at S = 1,000. What would settle it inside the pre-registered frame is a rerun of the cell at a larger S, which would be a new pre-registered decision, not done here.

## 10. Update 2026-12-19: P1 confirmation run, stop lifted

Sections 0 to 9 are left as written. Where sections 0, 3, 6 and 9.4 say the P1 stop stands, this section supersedes them on that point only. **P1's verdict is unchanged: falsified as written.**

- **The stop is lifted.** The confirmation run pre-registered in `stats-p1-confirmation.md` (committed before it ran, `8790e41`) gave `OUTCOME: LIFTED` (`stats-p1-confirmation-compare.txt`; result in its section 6; outputs in `5ff31d5`). It reran the two beta n = 5,000, r ∈ {5, 3} cells on a fresh data stream at S = 7,000, with the same code (`codeSha256` `3bffc70d…7b79`), 14,000 seeds and 0 collisions. All four B-PR comparisons fall within 0.03 of their predictions and both B1 coverages are above 0.875.
- **The original 0.494 was a low draw.** Focal cell (beta, n = 5,000, r = 5), B-PR coverage: **0.494 ± 0.0158** (S = 1,000, original run) against **0.5294 ± 0.0060** (S = 7,000, fresh stream). The difference is 0.0354 against a combined standard error of 0.0169, **about 2.1 combined standard errors** (hand arithmetic, checked with a one-off calculation that is not stored). The fresh value is 1.4368 MCSE below the derived 0.538. The two values are **not pooled**: the original cell was flagged because it looked extreme, so pooling it with the fresh value would bias the estimate.
- **The other five fresh numbers**: r = 5 B-PR pass 0.2361 ± 0.0051 (predicted 0.231); r = 3 B-PR pass 0.1680 ± 0.0045 (0.171) and coverage 0.6621 ± 0.0057 (0.658); B1 coverage 0.8966 ± 0.0036 (r = 5) and 0.9043 ± 0.0035 (r = 3), where the original focal-cell B1 coverage was 0.878 (section 9.3).
- **A post-hoc observation, not claimed as a finding.** The fresh B-PR coverage 0.5294 ± 0.0060 sits below the independent simulation's 0.5437 ± 0.0035 (section 9.1) by 0.0143, about 2.1 combined standard errors (hand arithmetic, checked as above), while both lie within 1.6 MCSE of the derivation. **B1 agrees with that simulation:** fresh 0.8966 ± 0.0036 against 0.9010 ± 0.0021, a difference of 0.0044 or about 1 combined standard error (hand arithmetic, not a command output). So the small gap, if it is more than noise, is in B-PR, a simulation-only baseline, and not in the selected method. The confirmation's rule was fixed against the derivation before the run, so this changes no verdict.
- **What this does not establish:** it supports the derivation, the B-PR code and the beta generator on these two cells; it does not prove them. The binary n = 5,000, r = 5 cell (Class B C3 coverage exactly 0.8750, section 8 item 2) was not re-tested.
- **Open for the owner, unchanged by this run** (details in ADR 0014): strict §7.2 against §10 for Class A; accepting the §7.5 product-risk flag (Class B N_MIN 300); C8 not assessed; C9 (BCa fails as aggregated, B1 passes); the binary n = 5,000, r = 5 cell, a candidate for a separate pre-registration; `CLASS_CONFIG` and the spec §7.6 amendment as code and spec follow-ups. The selection stays reported, not adopted.
