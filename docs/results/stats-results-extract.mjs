// RECORD, not a maintained tool: how the integrity checks and the extra numbers of docs/results/stats-results.md were
// produced (post-run, 2026-12-18). It only READS the two raw stage files and the sim analysis helpers; it writes nothing
// under packages/. It lives in docs/results so that it does not change codeSha256 (packages/stats/src, sim, core/src).
//
// usage (from the repository root):
//   pnpm --dir packages/stats exec tsx ../../docs/results/stats-results-extract.mjs integrity stats-results-integrity.txt
//   pnpm --dir packages/stats exec tsx ../../docs/results/stats-results-extract.mjs analysis  stats-results-extract.txt
import { readFileSync, writeFileSync } from 'node:fs';

import * as A from '../../packages/stats/sim/analysis.ts';
import { cellListSha256, digestOf } from '../../packages/stats/sim/runner.ts';
import { fullGrid, stageGrid } from '../../packages/stats/sim/scenarios.ts';
import { codeSha256 } from '../../packages/stats/sim/provenance.ts';
import { normalCdf, tQuantile } from '../../packages/stats/src/internal.ts';

const R = new URL('../results/', import.meta.url).pathname;
const read = (f) => readFileSync(R + f, 'utf8');
const out = [];
const p = (s = '') => out.push(s);
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : 'n/a');
const f4 = (x) => (Number.isFinite(x) ? x.toFixed(4) : 'n/a');
const part = process.argv[2];

function loadStage(s) {
  const text = read(`stats-sim-raw-stage${s}.jsonl`);
  const lines = text.split('\n');
  const trailingEmpty = lines.pop() === '';
  const header = JSON.parse(lines[0]);
  const cellLines = lines.slice(1);
  return { header, cellLines, cells: cellLines.map((l) => JSON.parse(l)), trailingEmpty };
}

// ------------------------------------------------------------------------------------------------ integrity
function integrity() {
  const full = fullGrid();
  const pre = new Map(full.map((c) => [c.id, c]));
  const planText = read('stats-run-plan-cells.txt');
  const timing = read('stats-sim-timing.txt');
  const projected = {
    1: Number(/Stage 1 \(n <= 300[^:]*: ([0-9.]+) h wall/.exec(timing)[1]),
    2: Number(/Stage 2 \(n > 300[^:]*: ([0-9.]+) h wall/.exec(timing)[1]),
  };
  const allIds = [];
  const codeNow = codeSha256();
  const headers = [];
  let totalWall = 0;
  let totalProjected = 0;
  for (const s of [1, 2]) {
    const { header, cellLines, cells, trailingEmpty } = loadStage(s);
    headers.push(header);
    const plan = stageGrid(s);
    const log = read(`stats-sim-run-stage${s}.txt`);
    const logDigest = /cellsSha256=([0-9a-f]+)/.exec(log)[1];
    const wall = Number(/wall seconds this session=([0-9.]+)/.exec(log)[1]);
    const logSeeds = Number(/seeds checked=([0-9]+)/.exec(log)[1]);
    p(`== Stage ${s} ==`);
    p(`file ends with newline: ${trailingEmpty}; header type ${header.type}, stage ${header.stage}, tier ${header.tier}`);
    p(`cells in file ${cells.length}; planned by stageGrid(${s}) ${plan.length}; unique ids ${new Set(cells.map((c) => c.id)).size}`);
    p(`(a) cellsSha256 in header   ${header.cellsSha256}`);
    p(`    cellsSha256 in log      ${logDigest}`);
    p(`    recomputed from cell lines (SHA-256 of lines joined by \\n + trailing \\n)  ${digestOf(cellLines)}`);
    const specHash = cellListSha256(cells.map((c) => c.spec));
    p(`    cellListSha256 in header                      ${header.cellListSha256}`);
    p(`    cellListSha256 from specs embedded in results ${specHash}`);
    p(`    cellListSha256 from stageGrid(${s}) in current code ${cellListSha256(plan)}`);
    p(`    hash appears in the pre-run dry-run record (stats-run-plan-cells.txt): ${planText.includes(header.cellListSha256)}`);
    p(`    cellsSha256 differs from cellListSha256 (they hash results+specs vs specs only): ${header.cellsSha256 !== header.cellListSha256}`);
    let specMismatch = 0, idMismatch = 0, sMismatch = 0, sChanged = 0, notOk = 0, partial = 0, reps = 0, seedsExpected = 0;
    const groups = {};
    cells.forEach((c, i) => {
      allIds.push(c.id);
      if (cellListSha256([c.spec]) !== cellListSha256([plan[i]])) specMismatch++;
      if (c.id !== c.spec.id || c.id !== plan[i].id) idMismatch++;
      if (c.S !== c.spec.S) sMismatch++;
      if (pre.get(c.id)?.S !== c.S) sChanged++;
      if (c.status !== 'ok') notOk++;
      reps += c.S;
      const g = (groups[c.spec.group] ??= { cells: 0, S: 0, seeds: 0, changed: 0 });
      g.cells++;
      g.S += c.S;
      if (pre.get(c.id)?.S !== c.S) g.changed++;
      const std = ['standard', 'bsize', 'spot'].includes(c.spec.kind);
      if (std && c.status === 'ok') {
        const k = Math.min(c.S, c.spec.bcaReps ?? c.S);
        g.seeds += k;
        seedsExpected += k;
      }
      for (const [m, a] of Object.entries(c.methods ?? {})) {
        const want = c.spec.bcaReps !== undefined && ['bca', 'pct', 'signflip'].includes(m) ? c.spec.bcaReps : c.S;
        if (a.reps !== want || a.raw.pass + a.raw.fail + a.raw.inc !== a.reps) partial++;
        for (const gg of Object.values(a.byM)) if (gg.pass + gg.fail + gg.inc !== a.reps) partial++;
      }
      if (std) for (const m of c.spec.methods) if (c.methods[m] === undefined && !(m === 'tango' && !c.spec.classA)) partial++;
      if (c.shared) for (const x of Object.values(c.shared)) if (x.baselines !== c.S) partial++;
      if (c.multi) for (const x of Object.values(c.multi)) if (x.reps !== c.S) partial++;
      if (c.spec.kind === 'bsize' && c.bsize?.reps !== c.S) partial++;
      if (c.spec.v4 === true && c.checks?.v4?.reps !== c.S) partial++;
    });
    p(`    executed specs differing from stageGrid(${s}) at the same index: ${specMismatch}; id mismatches: ${idMismatch}; S != spec.S: ${sMismatch}`);
    p(`    cells whose S differs from the PRE-REGISTERED S (fullGrid): ${sChanged}` + (s === 1 ? ' (expected 0)' : ' (expected 72: R1 halving at n = 1000 and 5000)'));
    p(`(b) replicates planned (sum of S) ${plan.reduce((a, c) => a + c.S, 0)}; in file ${reps}`);
    p(`    seeds checked: header ${header.seedsChecked}; log ${logSeeds}; expected from the code (BCa seed per replicate that ran BCa) ${seedsExpected}; collisions ${header.seedCollisions}`);
    for (const [g, v] of Object.entries(groups))
      p(`      group ${g}: cells ${v.cells}, replicates ${v.S}, seeds recorded ${v.seeds}, gap ${v.S - v.seeds}, cells with changed S ${v.changed}`);
    p(`(c) infeasible/not ok cells ${notOk}; structurally partial cells (missing method, reps != S or != bcaReps, count sums, G5/G6/G8/V4 reps) ${partial}`);
    p(`    resumedCells ${header.resumedCells}; sessions ${header.sessions.length}; workers ${header.sessions.map((x) => x.workers)}; commit ${header.sessions.map((x) => x.commit)}`);
    p(`    dirty ${header.sessions.map((x) => x.dirty)}; dirtyRelevant ${header.sessions.map((x) => x.dirtyRelevant)}; codeSha256 ${header.codeSha256}`);
    p(`    node ${header.sessions[0].node}; v8 ${header.sessions[0].v8}; platform ${header.sessions[0].platform}`);
    p(`(d) wall seconds this session ${wall} (${(wall / 3600).toFixed(2)} h); projected ${projected[s]} h; actual/projected ${(wall / 3600 / projected[s]).toFixed(2)}`);
    totalWall += wall;
    totalProjected += projected[s];
    p();
  }
  p('== Both stages ==');
  const uniq = new Set(allIds);
  p(`cells ${allIds.length}; unique ids ${uniq.size}; fullGrid cells ${full.length}; fullGrid ids not executed ${full.filter((c) => !uniq.has(c.id)).length}; executed ids not in fullGrid ${allIds.filter((i) => !pre.has(i)).length}`);
  p(`same codeSha256 in both headers: ${headers[0].codeSha256 === headers[1].codeSha256}; same commit: ${headers[0].sessions[0].commit === headers[1].sessions[0].commit}`);
  p(`codeSha256 of the CURRENT tree (packages/stats/src, sim, packages/core/src, non-test .ts): ${codeNow}`);
  p(`current tree equals the code that produced the run: ${codeNow === headers[0].codeSha256}`);
  p(`(d) total wall ${(totalWall / 3600).toFixed(2)} h vs projected ${totalProjected.toFixed(2)} h; actual/projected ${(totalWall / 3600 / totalProjected).toFixed(2)}; projected/actual ${(totalProjected / (totalWall / 3600)).toFixed(2)}`);
}

// ------------------------------------------------------------------------------------------------ analysis
function analysis() {
  const cells = [1, 2].flatMap((s) => A.parseRun(read(`stats-sim-raw-stage${s}.jsonl`)));
  const ok = cells.filter((c) => c.status === 'ok');
  const std = (c) => c.spec.kind === 'standard';

  // ---- C1–C3 worst values for a (class, method, N, m)
  const worst = (cls, method, N, m) => {
    const mine = cells.filter((c) => A.isValidityCell(c) && A.classOf(c) === cls && c.spec.n >= N);
    const w = {
      pass: { v: -1 }, fail: { v: -1 }, aaFail: { v: -1 }, cover: { v: 2 }, hi: { v: -1 }, lo: { v: -1 }, uncond: { v: 2 },
    };
    const upd = (k, v, se, id, gt) => {
      if (gt ? v > w[k].v : v < w[k].v) w[k] = { v, se, id };
    };
    for (const c of mine) {
      const r = A.cellRates(c, method, m);
      if (r === null) continue;
      if (c.spec.deltaRatio === -1) {
        upd('pass', r.pass.p, r.pass.se, c.id, true);
        upd('fail', r.fail.p, r.fail.se, c.id, true);
      } else if (c.spec.deltaRatio === 0) upd('aaFail', r.fail.p, r.fail.se, c.id, true);
      if (method !== 'b0' && method !== 'signflip') {
        if (r.guardIn >= 100) {
          upd('cover', r.coverage.p, r.coverage.se, c.id, false);
          upd('hi', r.missHi.p, r.missHi.se, c.id, true);
          upd('lo', r.missLo.p, r.missLo.se, c.id, true);
        }
        upd('uncond', r.coverageAll.p, r.coverageAll.se, c.id, false);
      }
    }
    return { w, cellsChecked: mine.length };
  };
  const show = (label, cls, method, N, m) => {
    const { w, cellsChecked } = worst(cls, method, N, m);
    const line = (name, k, thr, dir) => {
      const x = w[k];
      return `    ${name.padEnd(34)} ${f4(x.v)} ± ${f4(x.se)} (thr ${dir}${thr}; headroom ${f3(Math.abs(thr - x.v) / x.se)} MCSE)  ${x.id}`;
    };
    p(`${label}: class ${cls} ${method} at (N=${N}, m=${m}), ${cellsChecked} validity cells`);
    p(line('C1 worst P(pass) at Δ=−δ', 'pass', 0.075, '≤'));
    p(line('C1 worst P(fail) at Δ=−δ', 'fail', 0.075, '≤'));
    p(line('C2 worst A/A P(fail)', 'aaFail', 0.05, '≤'));
    p(line('C3 min coverage (guarded)', 'cover', 0.875, '≥'));
    p(line('C3 max upper miss P(hi<Δ)', 'hi', 0.075, '≤'));
    p(line('C3 max lower miss P(lo>Δ)', 'lo', 0.075, '≤'));
    p(line('unconditional coverage, min', 'uncond', 0.875, 'ref '));
  };
  p('== C1–C3: worst cells of the methods the strict procedure selects (and the alternatives) ==');
  show('SELECTED (strict)', 'A', 'b1', 30, 0);
  show('SELECTED (strict)', 'B', 'b1', 300, 0);
  show('alternative: Tango, tied', 'A', 'tango', 20, 0);
  show('alternative: B1 (§10 reading)', 'A', 'b1', 20, 10);
  show('alternative: BCa', 'B', 'bca', 300, 0);
  show('alternative: BCa', 'A', 'bca', 100, 0);
  p();

  // ---- blockers
  p('== What blocks smaller N (strict violations; * = marginal, within 2 MCSE) ==');
  const blockers = (cls, method, N, mm) => {
    const e = A.evaluatePair(cells, cls, method, N, mm);
    const byCell = new Map();
    for (const v of e.violations) {
      const list = byCell.get(v.cellId) ?? [];
      list.push(`${v.criterion}=${f3(v.value)}${v.marginal ? '*' : ''}`);
      byCell.set(v.cellId, list);
    }
    p(`class ${cls} ${method} N=${N} m=${mm}: valid ${e.valid}, ${e.violations.length} violations in ${byCell.size} cells of ${e.cellsChecked}`);
    const shapes = {};
    for (const id of byCell.keys()) {
      const sh = id.split(':')[1];
      shapes[sh] = (shapes[sh] ?? 0) + 1;
    }
    p(`    violating cells by shape: ${JSON.stringify(shapes)}`);
    if (byCell.size <= 8) for (const [id, l] of byCell) p(`      ${id}: ${l.join(', ')}`);
  };
  for (const [cls, method, N] of [['B', 'b1', 20], ['B', 'b1', 30], ['B', 'b1', 100], ['B', 'bca', 20], ['B', 'bca', 100], ['B', 'bca', 300], ['A', 'b1', 20], ['A', 'bca', 30], ['A', 'tango', 20]])
    blockers(cls, method, N, 0);
  for (const mm of [5, 10, 20]) blockers('B', 'b1', 100, mm);
  p();

  // ---- strict vs §10 reading
  p('== Selection: strict reading (spec §7.2, as implemented before the run) against the hypotheses-§10 marginal-neighbour reading ==');
  const decide = (qs) => {
    let winner = null;
    for (const q of qs) {
      if (winner === null) { winner = q; continue; }
      const tie = 2 * Math.sqrt(q.power.se ** 2 + winner.power.se ** 2);
      const diff = q.power.mean - winner.power.mean;
      const order = ['b1', 'bca', 'tango', 'signflip'];
      if (diff > tie || (Math.abs(diff) <= tie && order.indexOf(q.method) < order.indexOf(winner.method))) winner = q;
    }
    return winner;
  };
  for (const cls of ['A', 'B']) {
    for (const lenient of [false, true]) {
      const qs = A.SELECTABLE[cls].flatMap((method) => {
        const q = A.smallestValidPair(cells, cls, method, lenient);
        return q === null ? [] : [{ ...q, power: A.pilotPower(cells, cls, method, q.N, q.m) }];
      });
      for (const q of qs) p(`class ${cls} ${lenient ? '§10 ' : 'strict'}: ${q.method} qualifies at (N=${q.N}, m=${q.m}), pilot power ${f4(q.power.mean)} ± ${f4(q.power.se)}`);
      const w = decide(qs);
      p(`class ${cls} ${lenient ? '§10 ' : 'strict'} WINNER: ${w === null ? 'none' : `${w.method} (N=${w.N}, m=${w.m})`}`);
      if (qs.length > 1) {
        const a = qs[0];
        for (const b of qs.slice(1)) p(`    tie test ${a.method} vs ${b.method}: diff ${f4(b.power.mean - a.power.mean)}, tie margin 2·sqrt(se²+se²) = ${f4(2 * Math.hypot(a.power.se, b.power.se))}`);
      }
    }
  }
  p();

  // ---- C4 with MCSE
  p('== C4 with MCSE (G1G2, Δ=−δ, Class B, n ≥ 100, r ∈ {3,5}) ==');
  for (const c of ok.filter((x) => x.spec.group === 'G1G2' && x.spec.deltaRatio === -1 && !x.spec.classA && x.spec.n >= 100 && x.spec.r > 1)) {
    const b0 = A.cellRates(c, 'b0', 0), bp = A.cellRates(c, 'bpr', 0);
    p(`  ${c.spec.scale} n=${c.spec.n} r=${c.spec.r} S=${c.S}: B0 pass ${f4(b0.pass.p)} ± ${f4(b0.pass.se)}; B-PR pass ${f4(bp.pass.p)} ± ${f4(bp.pass.se)}; B-PR coverage ${f4(bp.coverageAll.p)} ± ${f4(bp.coverageAll.se)}`);
  }
  p();

  // ---- P1 as written
  p('== P1 as written (B-PR at the margin, n ≥ 300; falsified if > 0.03 from 0.171/0.658 (r=3) or 0.231/0.538 (r=5)) ==');
  let p1Breach = 0;
  for (const c of ok.filter((x) => x.spec.group === 'G1G2' && x.spec.deltaRatio === -1 && x.spec.n >= 300 && x.spec.r > 1)) {
    const bp = A.cellRates(c, 'bpr', 0);
    const pred = c.spec.r === 3 ? [0.171, 0.658] : [0.231, 0.538];
    const d1 = bp.pass.p - pred[0], d2 = bp.coverageAll.p - pred[1];
    const flag = (d) => (Math.abs(d) > 0.03 ? ' BREACH' : '');
    if (Math.abs(d1) > 0.03) p1Breach++;
    if (Math.abs(d2) > 0.03) p1Breach++;
    p(`  ${c.spec.scale} n=${c.spec.n} r=${c.spec.r} S=${c.S}: pass ${f4(bp.pass.p)} (diff ${f4(d1)}${flag(d1)}); coverage ${f4(bp.coverageAll.p)} (diff ${f4(d2)}${flag(d2)}, MCSE ${f4(bp.coverageAll.se)})`);
  }
  p(`  comparisons beyond 0.03: ${p1Breach}`);
  p();

  // ---- C5 / C5b / C6
  p('== C5 with MCSE ==');
  let maxDev = 0;
  for (const c of ok.filter((x) => x.spec.group === 'G1G2' && x.spec.deltaRatio === 0 && !x.spec.classA && [30, 100, 300, 1000].includes(x.spec.n))) {
    const r = A.cellRates(c, 'b1', 0);
    const pred = normalCdf((c.spec.delta * Math.sqrt(c.spec.n)) / c.calibration.sigmaD - tQuantile(0.95, c.spec.n - 1));
    const dev = r.pass.p - pred;
    maxDev = Math.max(maxDev, Math.abs(dev));
    p(`  ${c.spec.scale} r=${c.spec.r} n=${c.spec.n}: sim ${f4(r.pass.p)} ± ${f4(r.pass.se)}, formula ${f4(pred)}, diff ${f4(dev)}`);
  }
  p(`  max |diff| ${f4(maxDev)} (tolerance 0.10)`);
  p('== C5b with MCSE ==');
  for (const c of ok.filter((x) => x.spec.group === 'G1G2' && x.spec.deltaRatio === 0 && !x.spec.classA && [100, 300].includes(x.spec.n))) {
    const g = c.guidance;
    const q = g.conservativeAtLeast / g.counted;
    const se = Math.sqrt((q * (1 - q)) / g.counted);
    p(`  ${c.spec.scale} r=${c.spec.r} n=${c.spec.n}: conservative ${g.conservativeAtLeast}/${g.counted} = ${f4(q)} ± ${f4(se)} (distance from 0.75: ${f3((q - 0.75) / se)} MCSE); point ${f4(g.pointAtLeast / g.counted)}`);
  }
  p('== C6 exact differences (beta, realised ρ ≥ 0.5, Δ=0) ==');
  for (const c of ok.filter((x) => x.spec.group === 'G1G2' && x.spec.scale === 'beta' && x.spec.deltaRatio === 0 && [100, 300].includes(x.spec.n))) {
    const a = A.cellRates(c, 'b1', 0), b = A.cellRates(c, 'b2', 0);
    const [sx, sy, sxx, syy, sxy, n] = c.corr;
    const rho = (n * sxy - sx * sy) / Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy));
    if (!(rho >= 0.5)) continue;
    const need = 2 * Math.SQRT2 * Math.max(a.pass.se, b.pass.se);
    p(`  r=${c.spec.r} n=${c.spec.n} ρ=${f3(rho)}: B1 ${f4(a.pass.p)} B2 ${f4(b.pass.p)} diff ${f4(a.pass.p - b.pass.p)} needs > ${f4(need)}`);
  }
  p();

  // ---- C9 per method
  p('== C9 per method (24 G6 cells each; S=4000) ==');
  for (const method of ['b1', 'bca']) {
    let worstAll = { v: -1 }, worstOne = { v: -1 }, bad = 0, worstUnadj = { v: -1 }, fb = { v: -1 };
    for (const c of ok.filter((x) => x.spec.group === 'G6')) {
      const a = c.multi[method];
      const isAll = c.spec.situation === 'all-margin';
      const holm = (isAll ? a.anyFailCombine : a.overallPassCombine) / a.reps;
      const bonf = isAll ? a.anyFailBonferroni / a.reps : holm;
      const se = Math.sqrt((holm * (1 - holm)) / a.reps);
      if (holm > 0.075 || bonf > 0.075) bad++;
      const tgt = isAll ? worstAll : worstOne;
      if (holm > tgt.v) Object.assign(tgt, { v: holm, se, id: c.id });
      if (isAll && c.spec.K === 5) { const u = a.anyFailUnadjusted / a.reps; if (u > worstUnadj.v) worstUnadj = { v: u, id: c.id }; }
      if (c.spec.n >= 100 && a.fallbackFamilies / a.reps > fb.v) fb = { v: a.fallbackFamilies / a.reps, id: c.id };
    }
    p(`  ${method}: cells over 0.075 (Holm or Bonferroni): ${bad}; worst all-at-margin any-fail ${f4(worstAll.v)} ± ${f4(worstAll.se)} (${worstAll.id}); worst one-at-margin overall-pass ${f4(worstOne.v)} ± ${f4(worstOne.se)} (${worstOne.id}); K=5 unadjusted any-fail max ${f4(worstUnadj.v)}; worst fallback share at n ≥ 100 ${f4(fb.v)} (${fb.id})`);
  }
  p();

  // ---- C10
  p('== C10 (G8) with a bound on the MCSE of the paired difference, sqrt(flip/reps) ==');
  for (const c of ok.filter((x) => x.spec.group === 'G8')) {
    const b = c.bsize;
    const flip = b.disagree / b.reps;
    p(`  ${c.id}: |Δpass| ${f4(Math.abs(b.passB - b.pass4k) / b.reps)}, |Δfail| ${f4(Math.abs(b.failB - b.fail4k) / b.reps)}, flip ${f4(flip)}, MCSE of paired difference ≤ ${f4(Math.sqrt(flip / b.reps))}`);
  }
  p('== P9 from V4 (production seed vs independent seed, both B = 4000, S = 10000) ==');
  for (const c of ok.filter((x) => x.checks?.v4)) p(`  ${c.id}: verdict disagreement ${f4(c.checks.v4.verdictDisagree / c.checks.v4.reps)} ± ${f4(Math.sqrt((c.checks.v4.verdictDisagree / c.checks.v4.reps) / c.checks.v4.reps))}`);
  p();

  // ---- V1b / V5 detail
  p('== V1b and V5 detail ==');
  for (const c of ok.filter((x) => std(x) && x.spec.shape !== 'mcar' && x.calibration !== null)) {
    const S = c.S, mean = c.moments.estSum / S, sd = Math.sqrt(Math.max(0, c.moments.estSumSq / S - mean * mean));
    const z = (mean - c.calibration.target) / (sd / Math.sqrt(S));
    if (Math.abs(z) > 3) p(`  V1b ${c.id}: S ${S}, mean Δ̂ ${mean.toFixed(6)}, target ${c.calibration.target.toFixed(6)}, z ${z.toFixed(3)}; used by a criterion: ${c.spec.validity}`);
  }
  const v1bN = ok.filter((x) => std(x) && x.spec.shape !== 'mcar' && x.calibration !== null).length;
  p(`  cells checked ${v1bN}; chance expected exceedances at 3 SE ${(v1bN * 0.0027).toFixed(2)}`);
  for (const c of ok) {
    if (c.indicator === null) continue;
    const bound = 4 / Math.sqrt(c.S);
    for (const [k, l] of [['pass', c.indicator.lagPass], ['fail', c.indicator.lagFail]]) {
      const n = l.pairs;
      const v = (n * l.sumXX - l.sumX ** 2) * (n * l.sumYY - l.sumY ** 2);
      const r = v > 0 ? (n * l.sumXY - l.sumX * l.sumY) / Math.sqrt(v) : 0;
      if (Math.abs(r) > bound) p(`  V5 ${c.id} ${k}: lag-1 ${r.toFixed(5)} > ${bound.toFixed(5)}; events (sum of indicator) ${l.sumY}; adjacent event pairs ${l.sumXY}; used by a criterion: ${c.spec.validity}`);
    }
  }
  p();

  // ---- D4
  p('== D4 / G4: A/A P(pass), B1 and BCa, r=3, by δ, at n=100 and n=300 ==');
  for (const n of [100, 300])
    for (const scale of ['binary', 'beta'])
      for (const delta of [0.02, 0.03, 0.05, 0.1]) {
        const c = ok.find((x) => (x.spec.group === 'G4' || x.spec.group === 'G1G2') && x.spec.delta === delta && x.spec.scale === scale && x.spec.n === n && x.spec.r === 3 && x.spec.deltaRatio === 0 && x.spec.shape === 'base');
        const a = A.cellRates(c, 'b1', 0), b = A.cellRates(c, 'bca', 0);
        p(`  n=${n} ${scale} δ=${delta}: B1 ${f4(a.pass.p)} ± ${f4(a.pass.se)}; BCa ${f4(b.pass.p)}; ≥ 0.50: ${a.pass.p >= 0.5}; with the selected class-B guard N_MIN=300: ${n >= 300 ? f4(a.pass.p) : '0 (inconclusive, n < N_MIN)'}`);
      }
  p();

  // ---- P2 incl r=1
  p('== P2 including r = 1 (B0 false pass at Δ=−δ, G1G2, n ≥ 100; predicted 0.45–0.55) ==');
  let outside = 0;
  for (const c of ok.filter((x) => x.spec.group === 'G1G2' && x.spec.deltaRatio === -1 && x.spec.n >= 100)) {
    const r = A.cellRates(c, 'b0', 0);
    const bad = r.pass.p < 0.45 || r.pass.p > 0.55;
    if (bad) outside++;
    if (c.spec.r === 1 || bad) p(`  ${c.spec.scale} n=${c.spec.n} r=${c.spec.r}: ${f4(r.pass.p)} ± ${f4(r.pass.se)}${bad ? ' OUTSIDE' : ''}`);
  }
  p(`  cells outside 0.45–0.55: ${outside}`);
  p();

  // ---- P3 / P8
  p('== P3: B1 and BCa violations at N=20 by shape (class B, strict) ==');
  for (const method of ['b1', 'bca']) {
    const e = A.evaluatePair(cells, 'B', method, 20, 0);
    const cnt = {};
    for (const v of e.violations) { const sh = v.cellId.split(':')[1]; cnt[sh] = (cnt[sh] ?? new Set()); cnt[sh].add(v.cellId); }
    p(`  ${method}: ${Object.entries(cnt).map(([k, v]) => `${k}:${v.size}`).join(' ')}`);
  }
  p('== P8 second clause: mean |P(pass) BCa − percentile| by shape (n ≤ 100, base and G3, Δ ∈ {0,−δ}) ==');
  const by = {};
  for (const c of ok.filter((x) => (x.spec.group === 'G1G2' || x.spec.group === 'G3') && x.spec.n <= 100 && (x.spec.deltaRatio === 0 || x.spec.deltaRatio === -1))) {
    const a = A.cellRates(c, 'bca', 0), b = A.cellRates(c, 'pct', 0);
    if (!a || !b) continue;
    (by[c.spec.shape] ??= []).push(Math.abs(a.pass.p - b.pass.p));
  }
  for (const [k, v] of Object.entries(by).sort((x, y) => y[1].reduce((s, t) => s + t, 0) / y[1].length - x[1].reduce((s, t) => s + t, 0) / x[1].length))
    p(`  ${k.padEnd(7)} cells ${String(v.length).padStart(3)}  mean ${f4(v.reduce((s, t) => s + t, 0) / v.length)}  max ${f4(Math.max(...v))}`);
}

if (part === 'integrity') integrity();
else if (part === 'analysis') analysis();
else throw new Error('usage: stats-results-extract.mjs integrity|analysis');
const target = process.argv[3]; // optional output file name inside docs/results
if (target === undefined) process.stdout.write(`${out.join('\n')}\n`);
else writeFileSync(R + target, `${out.join('\n')}\n`);
