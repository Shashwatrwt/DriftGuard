// RECORD, POST HOC (2026-12-18). Diagnosis of the P1 miss; it changes no verdict of docs/results/stats-results.md.
// Deliberately standalone: it imports nothing from packages/ (no harness code path). It reads the two raw stage files
// only for the pattern table (part `pattern`); the derivation and the independent simulation need no harness output.
//
//   node docs/results/stats-posthoc-p1.mjs derive  stats-posthoc-p1-derive.txt
//   node docs/results/stats-posthoc-p1.mjs sim <S> <seed> stats-posthoc-p1-sim.txt     (n = 5000, r = 5, beta scores)
//   node docs/results/stats-posthoc-p1.mjs pattern stats-posthoc-p1-pattern.txt
import { readFileSync, writeFileSync } from 'node:fs';

const R = new URL('.', import.meta.url).pathname;
const out = [];
const p = (s = '') => out.push(s);
const f4 = (x) => x.toFixed(4);

// ---------------------------------------------------------------------------- own normal cdf / quantile (no library)
function erfc(x) {
  // Numerical Recipes erfc, relative error < 1.2e-7 everywhere; refined by one Newton-free series for small x below
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
const Phi = (x) => 0.5 * erfc(-x / Math.SQRT2);
function PhiInv(q) {
  let lo = -10, hi = 10;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (Phi(mid) < q) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
// Cornish-Fisher expansion of the t quantile (error < 1e-7 for df >= 1000)
const tq = (q, df) => {
  const z = PhiInv(q);
  return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2);
};

// ---------------------------------------------------------------------------- part 1: derivation
function derive() {
  p('POST HOC derivation of the B-PR margin false-pass rate and coverage, from the definition in spec §6 only.');
  p('Definition: B-PR = the B1 interval  Δ̂ ± t_{0.95, n−1}·s/√(Σ r_i)  with Σ r_i the number of attempts per side. With the same repeat count r in every case Σ r_i = n·r,');
  p('so  half-width(B-PR) = half-width(B1)/√r.  Let T = (Δ̂ − Δ)/(s/√n); for large n, T ≈ N(0, 1) (central limit theorem on the mean of n i.i.d. case differences).');
  p('  coverage(B-PR)   = P(|T| ≤ t/√r)           ≈ 2Φ(t/√r) − 1');
  p('  false pass at the margin (Δ = −δ): pass iff lo > −δ  ⇔  T > t/√r                ≈ 1 − Φ(t/√r)');
  p('  false fail at the margin: hi < −δ  ⇔  T < −t/√r                                  ≈ 1 − Φ(t/√r)');
  p('The distribution of the scores (binary, beta), κ, σ_θ, β never enters: only the normality of T. Self-check of the own Φ: Φ(1.6448536) = ' + Phi(1.6448536269514722).toFixed(7) + ' (should be 0.9500000).');
  p();
  p('   n    r   t_{0.95,n−1}   t/√r    coverage(B-PR)   false pass    (pre-registered P1: r=3 0.171/0.658, r=5 0.231/0.538)');
  for (const n of [300, 1000, 5000, 1e9]) {
    for (const r of [1, 3, 5]) {
      const t = tq(0.95, n - 1);
      const a = t / Math.sqrt(r);
      p(`${String(n).padStart(8)} ${String(r).padStart(3)}   ${t.toFixed(5)}   ${a.toFixed(4)}   ${f4(2 * Phi(a) - 1)}           ${f4(1 - Phi(a))}`);
    }
  }
  p();
  p('Result: beta, n = 5000, r = 5: coverage(B-PR) = 2Φ(1.64516/√5) − 1 = ' + f4(2 * Phi(tq(0.95, 4999) / Math.sqrt(5)) - 1) + '; the pre-registered 0.538 is right (0.5382 to 4 decimals).');
  p('The harness value 0.494 (S = 1000) is 0.044 below it; with S = 1000 its MCSE is ' + f4(Math.sqrt(0.538 * 0.462 / 1000)) + ', so the gap is ' + ((0.538 - 0.494) / Math.sqrt(0.538 * 0.462 / 1000)).toFixed(2) + ' MCSE.');
}

// ---------------------------------------------------------------------------- part 2: independent simulation
function sfc32(a, b, c, d) {
  return () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}
function simulate(S, seed) {
  const u0 = sfc32(0x9e3779b9, 0x243f6a88, 0xb7e15162, seed >>> 0);
  for (let i = 0; i < 20; i++) u0();
  const U = () => {
    let u = u0();
    while (u === 0) u = u0();
    return u;
  };
  let spare = null;
  const N01 = () => {
    if (spare !== null) { const s = spare; spare = null; return s; }
    const r = Math.sqrt(-2 * Math.log(U()));
    const a = 2 * Math.PI * U();
    spare = r * Math.sin(a);
    return r * Math.cos(a);
  };
  const gamma = (k) => {
    if (k < 1) return gamma(k + 1) * Math.pow(U(), 1 / k);
    const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x, v;
      do { x = N01(); v = 1 + c * x; } while (v <= 0);
      v = v * v * v;
      const u = U();
      if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
  };
  const beta = (a, b) => { const x = gamma(a), y = gamma(b); return x / (x + y); };
  const expit = (x) => 1 / (1 + Math.exp(-x));

  const n = 5000, r = 5, kappa = 6, muTheta = 1, sdTheta = 1, sdEps = 0.5, betaShift = -0.244, delta = 0.05;
  // truth by quadrature: θ ~ N(1, 1) for the baseline; θ + ε ~ N(1, 1 + 0.25) for the candidate (θ and ε independent)
  const meanExpit = (mu, sd) => {
    let s = 0, w = 0;
    const K = 20000;
    for (let i = 0; i <= K; i++) {
      const z = -10 + (20 * i) / K;
      const dens = Math.exp(-0.5 * z * z);
      s += dens * expit(mu + sd * z);
      w += dens;
    }
    return s / w;
  };
  const Eb = meanExpit(muTheta, sdTheta);
  const Ec = meanExpit(muTheta + betaShift, Math.hypot(sdTheta, sdEps));
  const truth = Ec - Eb;
  p(`POST HOC independent simulation: beta scores, n = ${n}, r = ${r}, κ = ${kappa}, S = ${S}, seed ${seed}; generator, RNG (sfc32), Box–Muller, Marsaglia–Tsang gamma and the t quantile are all local to this file.`);
  p(`Quadrature (own, 20,001 trapezoid points on ±10 SD): E[p_b] = ${Eb.toFixed(6)}, E[p_c] = ${Ec.toFixed(6)}, Δ = ${truth.toFixed(6)} (the margin −δ = −${delta}; the harness calibrates β so that Δ = −δ exactly; a Δ of ${truth.toFixed(4)} does not matter for coverage and is used as the margin for the false-pass rate).`);
  const t = tq(0.95, n - 1);
  let cover = 0, coverB1 = 0, pass = 0, passB1 = 0, failB1 = 0, fail = 0;
  const started = Date.now();
  for (let rep = 0; rep < S; rep++) {
    let sum = 0, sumSq = 0;
    for (let i = 0; i < n; i++) {
      const th = muTheta + sdTheta * N01();
      const pb = expit(th);
      const pc = expit(th + betaShift + sdEps * N01());
      let mb = 0, mc = 0;
      for (let k = 0; k < r; k++) {
        mb += beta(pb * kappa, (1 - pb) * kappa);
        mc += beta(pc * kappa, (1 - pc) * kappa);
      }
      const d = (mc - mb) / r;
      sum += d;
      sumSq += d * d;
    }
    const est = sum / n;
    const s = Math.sqrt((sumSq - n * est * est) / (n - 1));
    const half1 = (t * s) / Math.sqrt(n);
    const halfP = half1 / Math.sqrt(r);
    if (est - halfP <= truth && truth <= est + halfP) cover++;
    if (est - halfP > truth) pass++;
    if (est + halfP < truth) fail++;
    if (est - half1 <= truth && truth <= est + half1) coverB1++;
    if (est - half1 > truth) passB1++;
    if (est + half1 < truth) failB1++;
  }
  const rate = (k) => `${f4(k / S)} ± ${f4(Math.sqrt(((k / S) * (1 - k / S)) / S))}`;
  p(`B-PR coverage ${rate(cover)}   (derived 0.5382; pre-registered 0.538; harness cell 0.494 ± 0.0158 at S = 1000)`);
  p(`B-PR false pass ${rate(pass)}  false fail ${rate(fail)}  (derived 0.2310)`);
  p(`B1   coverage ${rate(coverB1)}   (nominal 0.90)   false pass ${rate(passB1)}  false fail ${rate(failB1)}  (nominal 0.05)`);
  p(`wall ${((Date.now() - started) / 1000).toFixed(0)} s`);
}

// ---------------------------------------------------------------------------- part 3: pattern across all comparisons
function pattern() {
  const cells = [1, 2].flatMap((s) =>
    readFileSync(`${R}stats-sim-raw-stage${s}.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.type !== 'header'),
  );
  const rows = [];
  for (const c of cells) {
    const s = c.spec;
    if (s.group !== 'G1G2' || s.n < 300) continue;
    const bp = c.methods.bpr, b1 = c.methods.b1;
    const a = tq(0.95, s.n - 1) / Math.sqrt(s.r);
    const predCov = 2 * Phi(a) - 1;
    const predPass = 1 - Phi(a);
    const cov = bp.all.cover / bp.all.withInterval;
    const zc = (cov - predCov) / Math.sqrt((predCov * (1 - predCov)) / bp.all.withInterval);
    const cov1 = b1.all.cover / b1.all.withInterval;
    const z1 = (cov1 - 0.9) / Math.sqrt((0.9 * 0.1) / b1.all.withInterval);
    const row = { scale: s.scale, r: s.r, n: s.n, ratio: s.deltaRatio, S: c.S, cov, predCov, zc, cov1, z1 };
    if (s.deltaRatio === -1) {
      const pass = bp.byM['0'].pass / bp.reps;
      row.pass = pass;
      row.predPass = predPass;
      row.zp = (pass - predPass) / Math.sqrt((predPass * (1 - predPass)) / bp.reps);
      row.passDiff = pass - predPass;
    }
    rows.push(row);
  }
  p('POST HOC pattern of the B-PR comparisons at n >= 300 (G1G2, all six Δ/δ; coverage of the true Δ does not depend on Δ in theory).');
  p('Predictions are re-derived here (own Φ, t quantile at df n−1): coverage 2Φ(t/√r)−1, false pass 1−Φ(t/√r). z = (observed − predicted)/binomial MCSE at the predicted rate.');
  p('B1 columns: B1 coverage of the same cell (same replicates, same Δ̂ and s) against its nominal 0.90, and its z.');
  p('P1 as written covers only Δ = −δ cells (pass and coverage); the other Δ/δ rows are extra evidence for coverage.');
  p();
  rows.sort((x, y) => x.r - y.r || (x.scale < y.scale ? -1 : x.scale > y.scale ? 1 : 0) || x.n - y.n || y.ratio - x.ratio);
  p('r  scale   n     Δ/δ   S      cov(B-PR)  pred    z_cov    cov(B1)  z_B1   | margin cells: pass(B-PR)  pred   diff    z_pass');
  for (const x of rows)
    p(`${x.r}  ${x.scale.padEnd(6)} ${String(x.n).padStart(4)}  ${String(x.ratio).padStart(5)} ${String(x.S).padStart(5)}  ${f4(x.cov)}    ${f4(x.predCov)}  ${x.zc.toFixed(2).padStart(6)}   ${f4(x.cov1)}  ${x.z1.toFixed(2).padStart(6)}` + (x.pass === undefined ? '' : `   | ${f4(x.pass)}  ${f4(x.predPass)}  ${x.passDiff.toFixed(4).padStart(7)}  ${x.zp.toFixed(2).padStart(6)}`));
  p();
  const summarise = (label, sel, key) => {
    const z = rows.filter(sel).map((x) => x[key]).filter((v) => v !== undefined);
    if (z.length === 0) return;
    const m = z.reduce((a, b) => a + b, 0) / z.length;
    const v = z.reduce((a, b) => a + (b - m) ** 2, 0) / (z.length - 1 || 1);
    const big = z.filter((q) => Math.abs(q) > 2).length;
    p(`${label.padEnd(34)} comparisons ${String(z.length).padStart(3)}  mean z ${m.toFixed(2).padStart(6)}  Stouffer Z ${(z.reduce((a, b) => a + b, 0) / Math.sqrt(z.length)).toFixed(2).padStart(6)}  SD z ${Math.sqrt(v).toFixed(2)}  |z|>2: ${big} (expected ${(z.length * 0.0455).toFixed(1)})`);
  };
  p('Summary (under no bias: mean z ≈ 0, Stouffer Z ~ N(0,1), SD z ≈ 1):');
  summarise('B-PR coverage, all n>=300 rows', () => true, 'zc');
  for (const n of [300, 1000, 5000]) for (const r of [1, 3, 5]) summarise(`  coverage n=${n} r=${r}`, (x) => x.n === n && x.r === r, 'zc');
  for (const sc of ['binary', 'beta']) for (const r of [1, 3, 5]) summarise(`  coverage ${sc} r=${r} (all n)`, (x) => x.scale === sc && x.r === r, 'zc');
  summarise('B-PR margin false pass (r=3,5)', (x) => x.r > 1, 'zp');
  summarise('B1 coverage vs 0.90, all rows', () => true, 'z1');
  for (const r of [1, 3, 5]) summarise(`  B1 coverage r=${r}`, (x) => x.r === r, 'z1');
  p();
  const top = [...rows].sort((a, b) => Math.abs(b.zc) - Math.abs(a.zc)).slice(0, 8);
  p('Largest |z_cov| (B-PR): ' + top.map((x) => `${x.scale} r=${x.r} n=${x.n} Δ/δ=${x.ratio}: ${x.zc.toFixed(2)}`).join('; '));
  const focal = rows.find((x) => x.scale === 'beta' && x.r === 5 && x.n === 5000 && x.ratio === -1);
  p(`Focal cell (beta, r=5, n=5000, Δ/δ=−1, S=1000): B-PR coverage ${f4(focal.cov)} (z ${focal.zc.toFixed(2)}); B1 coverage ${f4(focal.cov1)} (z ${focal.z1.toFixed(2)}).`);
  const same = rows.filter((x) => x.scale === 'beta' && x.r === 5 && x.n === 5000);
  p('Same (scale, r, n) at the other Δ/δ: B-PR coverage ' + same.map((x) => `${x.ratio}: ${f4(x.cov)}`).join(', '));
  // Is B1's own coverage deviation tied to B-PR's in the same cell? (same data: B-PR covers iff |T| <= t/sqrt(r), B1 iff |T| <= t)
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const xs = rows.map((x) => x.zc), ys = rows.map((x) => x.z1);
  const mx = mean(xs), my = mean(ys);
  const cor = xs.reduce((s, v, i) => s + (v - mx) * (ys[i] - my), 0) / Math.sqrt(xs.reduce((s, v) => s + (v - mx) ** 2, 0) * ys.reduce((s, v) => s + (v - my) ** 2, 0));
  p(`Correlation across rows between z_cov(B-PR) and z_cov(B1) (same replicates): ${cor.toFixed(2)}`);
}

const part = process.argv[2];
let target;
if (part === 'derive') { derive(); target = process.argv[3]; }
else if (part === 'sim') { simulate(Number(process.argv[3]), Number(process.argv[4])); target = process.argv[5]; }
else if (part === 'pattern') { pattern(); target = process.argv[3]; }
else throw new Error('usage: derive|sim <S> <seed>|pattern [output file name inside docs/results]');
if (target === undefined) process.stdout.write(`${out.join('\n')}\n`);
else writeFileSync(R + target, `${out.join('\n')}\n`);
