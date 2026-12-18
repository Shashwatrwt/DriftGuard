// P1 confirmation run: driver (record, not a maintained tool). Pre-registration: docs/results/stats-p1-confirmation.md.
//
// It reruns two Stage 2 cells with ONLY `id` (suffix ':p1confirm', which re-keys the SHA-256 data stream) and `S` (7,000)
// changed, through the unchanged harness (`runStage`). It lives outside packages/ so that codeSha256 is unchanged.
//
//   pnpm --dir packages/stats exec node --import tsx ../../docs/results/stats-p1-confirmation.mjs <mode> [--workers N]
//
// modes: dry-run | self-test | run | compare   (details in the pre-registration, sections 2 to 5)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { cellRates, parseRun } from '../../packages/stats/sim/analysis.ts';
import { dataSeed } from '../../packages/stats/sim/dgm.ts';
import { collectProvenance } from '../../packages/stats/sim/provenance.ts';
import { cellListSha256, digestOf } from '../../packages/stats/sim/runner.ts';
import { MASTER, stageGrid } from '../../packages/stats/sim/scenarios.ts';
import { runStage } from '../../packages/stats/sim/store.ts';

// ---------------------------------------------------------------- constants fixed before any run
const EXPECTED_CODE = '3bffc70db4dccebb383f43d159f03bb0f0220c0604117d863a12442cfe7f7b79';
const STAGES_COMMIT = '50615a2bdb5b0513ebd83c53833066ae37650424';
const HASHED_DIRS = ['packages/stats/src', 'packages/stats/sim', 'packages/core/src'];
const SUFFIX = ':p1confirm';
const S_CONFIRM = 7000;
const ID_R5 = 'G1G2:base:beta:n5000:r5:dm1:e0p05'; // focal
const ID_R3 = 'G1G2:base:beta:n5000:r3:dm1:e0p05';
const SELFTEST_ID = 'G1G2:base:beta:n20:r5:dm1:e0p05';
const SELFTEST_S = 10_000;
const PRED = {
  [ID_R5]: { pass: 0.231, coverage: 0.538 },
  [ID_R3]: { pass: 0.171, coverage: 0.658 },
};
const TOL = 0.03;
const B1_MIN = 0.875;

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '../..');
const DRIVER_REL = 'docs/results/stats-p1-confirmation.mjs';
const DOC_REL = 'docs/results/stats-p1-confirmation.md';
const f = (name) => join(HERE, name);
const OUT = {
  dryrun: f('stats-p1-confirmation-dryrun.txt'),
  selftestRaw: f('stats-p1-confirmation-selftest.jsonl'),
  selftestLog: f('stats-p1-confirmation-selftest.txt'),
  raw: f('stats-p1-confirmation-raw.jsonl'),
  runLog: f('stats-p1-confirmation-run.txt'),
  compare: f('stats-p1-confirmation-compare.txt'),
  stage1: f('stats-sim-raw-stage1.jsonl'),
};

// ---------------------------------------------------------------- small helpers
const lines = [];
const say = (l) => {
  lines.push(l);
  process.stdout.write(`${l}\n`);
};
const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const sortedEntries = (x) =>
  Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const stable = (v) =>
  JSON.stringify(v, (_k, x) =>
    x !== null && typeof x === 'object' && !Array.isArray(x) ? sortedEntries(x) : x,
  );
function git(args) {
  try {
    return execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}
const gitOk = (args) => {
  try {
    execFileSync('git', ['-C', REPO, ...args], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const mcse = (p, n) => Math.sqrt((p * (1 - p)) / n);
const f4 = (x) => (Number.isFinite(x) ? x.toFixed(4) : String(x));
const recordedDriverHash = () =>
  existsSync(join(REPO, DOC_REL))
    ? (/Driver SHA-256: `([0-9a-f]{64})`/.exec(readFileSync(join(REPO, DOC_REL), 'utf8'))?.[1] ?? null)
    : null;
const readHeader = (file) => JSON.parse(readFileSync(file, 'utf8').split('\n')[0]);
const cellLinesOf = (file) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .slice(1)
    .filter((l) => l.length > 0);
const idOfLine = (line) => /^\{.*?"id":"([^"]+)"/.exec(line)?.[1];

/** The two planned cells: the Stage 2 cells with only id and S changed. */
function planned() {
  const grid = stageGrid(2);
  return [ID_R5, ID_R3].map((id) => {
    const orig = grid.find((c) => c.id === id);
    if (orig === undefined) throw new Error(`no Stage 2 cell ${id}`);
    const ok =
      orig.S === 1000 &&
      orig.group === 'G1G2' &&
      orig.scale === 'beta' &&
      orig.n === 5000 &&
      orig.deltaRatio === -1 &&
      orig.v4 === undefined &&
      orig.bcaReps === undefined &&
      orig.methods.includes('bpr') &&
      orig.methods.includes('b1');
    if (!ok) throw new Error(`Stage 2 cell ${id} is not what the pre-registration describes`);
    return { ...orig, id: `${id}${SUFFIX}`, S: S_CONFIRM };
  });
}

function gate(prov) {
  const problems = [];
  if (prov.codeSha256 !== EXPECTED_CODE) problems.push(`codeSha256 ${prov.codeSha256} != ${EXPECTED_CODE}`);
  if (prov.dirtyRelevant) problems.push('dirtyRelevant: files under the hashed directories differ from HEAD');
  if (git(['status', '--porcelain', '--', DRIVER_REL]) !== '') problems.push('the driver is modified or untracked in git');
  const recorded = recordedDriverHash();
  const actual = sha256File(join(REPO, DRIVER_REL));
  if (recorded !== actual) problems.push(`driver SHA-256 ${actual} != the one recorded in ${DOC_REL} (${String(recorded)})`);
  return problems;
}
function refuseIf(problems, logFile) {
  if (problems.length === 0) return;
  for (const p of problems) say(`REFUSED: ${p}`);
  writeFileSync(logFile, `${lines.join('\n')}\n`);
  process.exit(1);
}

/** Independence of the data streams (item 3): the suffixed ids against the original ids, replicates 0..S-1 of each. */
function independence() {
  const orig128 = new Set();
  const orig256 = new Set();
  for (const id of [ID_R5, ID_R3])
    for (let rep = 0; rep < S_CONFIRM; rep++) {
      const h = dataSeed(MASTER, id, rep, 'data');
      orig256.add(h);
      orig128.add(h.slice(0, 32));
    }
  let ok = true;
  const out = [];
  for (const id of [ID_R5, ID_R3]) {
    const mine256 = new Set();
    let ov256 = 0;
    let ov128 = 0;
    for (let rep = 0; rep < S_CONFIRM; rep++) {
      const h = dataSeed(MASTER, `${id}${SUFFIX}`, rep, 'data');
      mine256.add(h);
      if (orig256.has(h)) ov256++;
      if (orig128.has(h.slice(0, 32))) ov128++;
    }
    const dup = S_CONFIRM - mine256.size;
    if (ov256 > 0 || ov128 > 0 || dup > 0) ok = false;
    out.push(
      `  ${id}${SUFFIX}: data seeds for reps 0..${String(S_CONFIRM - 1)} against the original ids' reps 0..${String(S_CONFIRM - 1)} (both cells): overlap ${String(ov256)} of ${String(S_CONFIRM)} (256-bit digest), ${String(ov128)} (128-bit RNG state); duplicates inside the new stream ${String(dup)}`,
    );
  }
  // BCa seeds are SHA-256 of the canonical JSON of every case id; case ids are `${cellId}:${rep}:${i}`.
  const sample = `${ID_R5}${SUFFIX}:0:0`;
  const origSample = `${ID_R5}:0:0`;
  const structural = sample.includes(`${SUFFIX}:`) && !origSample.includes(`${SUFFIX}:`);
  if (!structural) ok = false;
  out.push(
    `  BCa seeds (structural): new case ids carry '${SUFFIX}:' after the cell id (e.g. ${sample}), original ones never do (e.g. ${origSample}); the original BCa seeds were not stored (results section 1b), so they are not compared directly; inside the new run the seed collision check (V3) applies`,
  );
  return { ok, out };
}

function selfTestIdentical() {
  if (!existsSync(OUT.selftestRaw)) return { ok: false, detail: 'self-test output file is missing' };
  const mine = cellLinesOf(OUT.selftestRaw);
  const stage1 = new Map();
  for (const l of readFileSync(OUT.stage1, 'utf8').split('\n')) {
    const id = idOfLine(l);
    if (id !== undefined) stage1.set(id, l);
  }
  const ref = stage1.get(SELFTEST_ID);
  const same = mine.length === 1 && ref !== undefined && mine[0] === ref;
  return { ok: same, detail: `self-test: ${same ? 1 : 0} identical, ${same ? 0 : 1} different (cell ${SELFTEST_ID}, S ${String(SELFTEST_S)}, original id)` };
}

const progress = (done, total, id, ms) =>
  process.stderr.write(`[${String(done)}/${String(total)}] ${id} ${(ms / 1000).toFixed(1)}s\n`);

// ---------------------------------------------------------------- modes
async function dryRun() {
  const prov = collectProvenance(1);
  const cells = planned();
  say('P1 confirmation: dry run (no replicates computed)');
  say(`provenance: ${JSON.stringify(prov)}`);
  say(`driver sha256 ${sha256File(join(REPO, DRIVER_REL))}; recorded in the document: ${String(recordedDriverHash())}`);
  for (const c of cells)
    say(`cell ${c.id}: S ${String(c.S)}, n ${String(c.n)}, r ${String(c.r)}, methods ${c.methods.join(',')}; MCSE at 0.5 ${f4(mcse(0.5, c.S))}`);
  say(`cell-list sha256 ${cellListSha256(cells)}`);
  say(`self-test cell ${SELFTEST_ID} at its original S ${String(SELFTEST_S)}`);
  const ind = independence();
  say(`independence check ${ind.ok ? 'PASS' : 'FAIL'}`);
  for (const l of ind.out) say(l);
  const problems = gate(prov);
  for (const p of problems) say(`GATE (would refuse run/self-test/compare): ${p}`);
  say(problems.length === 0 && ind.ok ? 'dry run OK' : 'dry run NOT OK');
  writeFileSync(OUT.dryrun, `${lines.join('\n')}\n`);
  if (problems.length > 0 || !ind.ok) process.exitCode = 1;
}

async function selfTest() {
  const prov = collectProvenance(1);
  refuseIf(gate(prov), OUT.selftestLog);
  if (existsSync(OUT.selftestRaw)) {
    say(`REFUSED: ${OUT.selftestRaw} already exists`);
    process.exit(1);
  }
  const cell = stageGrid(1).find((c) => c.id === SELFTEST_ID);
  if (cell === undefined || cell.S !== SELFTEST_S) throw new Error('self-test cell not as pre-registered');
  say(`provenance: ${JSON.stringify(prov)}`);
  const started = performance.now();
  const res = await runStage([cell], { out: OUT.selftestRaw, tier: 'p1-confirmation-selftest', stage: null, workers: 1, provenance: prov, progress });
  say(`cellsSha256=${res.cellsSha256}`);
  say(`wall seconds=${((performance.now() - started) / 1000).toFixed(1)}`);
  const r = selfTestIdentical();
  say(r.detail);
  writeFileSync(OUT.selftestLog, `${lines.join('\n')}\n`);
  if (!r.ok) process.exitCode = 1;
}

async function run() {
  const workers = Number(arg('workers') ?? 2);
  const prov = collectProvenance(workers);
  const problems = gate(prov);
  const st = selfTestIdentical();
  if (!st.ok) problems.push(`self-test has not passed: ${st.detail}`);
  else {
    const h = readHeader(OUT.selftestRaw);
    if (!h.sessions.every((s) => s.commit === prov.commit && s.codeSha256 === EXPECTED_CODE))
      problems.push('the self-test ran at a different commit or code hash than the current tree');
  }
  if (existsSync(OUT.raw)) problems.push(`${OUT.raw} already exists (a finished run is never overwritten)`);
  const ind = independence();
  if (!ind.ok) problems.push('independence check failed');
  refuseIf(problems, OUT.runLog);
  const cells = planned();
  say(`provenance: ${JSON.stringify(prov)}`);
  say(`driver sha256 ${sha256File(join(REPO, DRIVER_REL))}`);
  say(`cell-list sha256 ${cellListSha256(cells)}`);
  for (const l of ind.out) say(l);
  const started = performance.now();
  const res = await runStage(cells, { out: OUT.raw, tier: 'p1-confirmation', stage: null, workers, provenance: prov, progress });
  say(`cells=${String(res.cells)} resumed=${String(res.resumedCells)} computed=${String(res.computedCells)} workers=${String(workers)}`);
  say(`cellsSha256=${res.cellsSha256}`);
  say(`seeds checked=${String(res.seedsChecked)} collisions=${String(res.seedCollisions)}`);
  say(`ms per cell: ${res.msPerCell.map((m) => (m / 1000).toFixed(1)).join(' s, ')} s`);
  say(`wall seconds this session=${((performance.now() - started) / 1000).toFixed(1)}`);
  appendFileSync(OUT.runLog, `${lines.join('\n')}\n`);
  if (res.seedCollisions > 0) process.exitCode = 1;
}

function compare() {
  const prov = collectProvenance(1);
  const voids = [];
  const checks = [];
  const check = (name, ok, detail = '') => {
    checks.push(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `: ${detail}`}`);
    if (!ok) voids.push(`${name}${detail === '' ? '' : ` (${detail})`}`);
  };
  for (const p of gate(prov)) check('gate', false, p);

  const needFiles = [OUT.raw, OUT.runLog, OUT.selftestRaw, OUT.selftestLog];
  const missing = needFiles.filter((p) => !existsSync(p));
  if (missing.length > 0) {
    for (const m of missing) check('required file present', false, m);
    return finishCompare(checks, voids, [], false);
  }

  // --- self-test and provenance of every session
  const st = selfTestIdentical();
  check('self-test byte-identical to the Stage 1 line', st.ok, st.detail);
  const commits = new Set();
  for (const [label, file] of [['self-test', OUT.selftestRaw], ['run', OUT.raw]]) {
    const h = readHeader(file);
    check(`${label}: header codeSha256`, h.codeSha256 === EXPECTED_CODE, String(h.codeSha256));
    for (const s of h.sessions) {
      commits.add(s.commit);
      check(`${label}: session codeSha256 ${String(s.codeSha256).slice(0, 8)}…, dirtyRelevant ${String(s.dirtyRelevant)}`, s.codeSha256 === EXPECTED_CODE && s.dirtyRelevant === false);
    }
  }
  check('one commit across all sessions', commits.size === 1, [...commits].join(','));
  const commit = [...commits][0] ?? '';
  const recorded = recordedDriverHash();
  // The working-tree driver has the recorded SHA-256 (gate) and is clean; the same blob must be the one in the run's commit.
  const blobAtCommit = git(['rev-parse', `${commit}:${DRIVER_REL}`]);
  check('driver in that commit is the driver with the recorded SHA-256', blobAtCommit !== null && blobAtCommit === git(['hash-object', join(REPO, DRIVER_REL)]), `recorded ${String(recorded)}`);
  const docAtCommit = git(['show', `${commit}:${DOC_REL}`]);
  check('the pre-registration is in that commit and records the same driver hash', docAtCommit !== null && recorded !== null && docAtCommit.includes(recorded));
  check(`hashed directories identical between ${STAGES_COMMIT.slice(0, 7)} and ${commit.slice(0, 7)}`, gitOk(['diff', '--quiet', STAGES_COMMIT, commit, '--', ...HASHED_DIRS]));
  check('no .partial file left', !existsSync(`${OUT.raw}.partial`) && !existsSync(`${OUT.selftestRaw}.partial`));

  // --- cells
  const plan = planned();
  const header = readHeader(OUT.raw);
  const rawLines = cellLinesOf(OUT.raw);
  const cells = parseRun(readFileSync(OUT.raw, 'utf8'));
  check('exactly the 2 planned cells', cells.length === 2 && plan.every((p, i) => cells[i]?.id === p.id));
  check('header cellListSha256 equals the planned list', header.cellListSha256 === cellListSha256(plan));
  const logHash = [...readFileSync(OUT.runLog, 'utf8').matchAll(/^cellsSha256=([0-9a-f]{64})$/gm)].at(-1)?.[1];
  check('cellsSha256: log = header = recomputed', logHash === header.cellsSha256 && header.cellsSha256 === digestOf(rawLines), `${String(logHash).slice(0, 8)}…`);
  check(`seeds checked ${String(header.seedsChecked)} = 2 x S, collisions ${String(header.seedCollisions)} = 0`, header.seedsChecked === 2 * S_CONFIRM && header.seedCollisions === 0);
  plan.forEach((p, i) => {
    const c = cells[i];
    if (c === undefined) return;
    check(`${c.id}: spec equals the Stage 2 spec apart from id and S`, stable(c.spec) === stable(p) && c.S === S_CONFIRM && c.status === 'ok');
    const aggs = Object.entries(c.methods);
    check(`${c.id}: every method has reps = S`, aggs.length === p.methods.length && aggs.every(([, a]) => a.reps === S_CONFIRM));
    const mean = c.moments.estSum / c.S;
    const sd = Math.sqrt(Math.max(0, c.moments.estSumSq / c.S - mean * mean));
    const z = Math.abs(mean - (c.calibration?.target ?? 0)) / (sd / Math.sqrt(c.S));
    check(`${c.id}: V1b mean Δ̂ within 3 MCSE of the target`, z <= 3, `z ${z.toFixed(2)}`);
  });
  const ind = independence();
  check('independence of the data streams', ind.ok);
  for (const l of ind.out) checks.push(l);

  // --- the pre-registered comparisons
  const clauses = [];
  const rows = [];
  for (const [i, p] of plan.entries()) {
    const c = cells[i];
    const key = p.id.slice(0, -SUFFIX.length);
    const pred = PRED[key];
    const bpr = c === undefined ? null : cellRates(c, 'bpr', 0);
    const b1 = c === undefined ? null : cellRates(c, 'b1', 0);
    if (bpr === null || b1 === null) {
      check(`${p.id}: B-PR and B1 results present`, false);
      continue;
    }
    const dPass = bpr.pass.p - pred.pass;
    const dCov = bpr.coverageAll.p - pred.coverage;
    const tag = `r = ${String(p.r)}`;
    rows.push(`  ${tag}: B-PR pass ${f4(bpr.pass.p)} ± ${f4(bpr.pass.se)} (predicted ${pred.pass}, diff ${dPass >= 0 ? '+' : ''}${f4(dPass)}, ${f4(Math.abs(dPass) / bpr.pass.se)} MCSE) ${Math.abs(dPass) > TOL ? 'BEYOND 0.03' : 'within 0.03'}`);
    rows.push(`  ${tag}: B-PR coverage ${f4(bpr.coverageAll.p)} ± ${f4(bpr.coverageAll.se)} (predicted ${pred.coverage}, diff ${dCov >= 0 ? '+' : ''}${f4(dCov)}, ${f4(Math.abs(dCov) / bpr.coverageAll.se)} MCSE) ${Math.abs(dCov) > TOL ? 'BEYOND 0.03' : 'within 0.03'}`);
    rows.push(`  ${tag}: B1 coverage (guard m = 0) ${f4(b1.coverage.p)} ± ${f4(b1.coverage.se)} (needs >= ${B1_MIN}) ${b1.coverage.p < B1_MIN ? 'BELOW' : 'ok'}; B1 unconditional coverage ${f4(b1.coverageAll.p)}; B1 pass ${f4(b1.pass.p)}`);
    if (Math.abs(dCov) > TOL) clauses.push(`B-PR coverage (${tag}: ${f4(bpr.coverageAll.p)} against ${pred.coverage})`);
    if (Math.abs(dPass) > TOL) clauses.push(`B-PR pass rate (${tag}: ${f4(bpr.pass.p)} against ${pred.pass})`);
    if (b1.coverage.p < B1_MIN) clauses.push(`B1 coverage below ${B1_MIN} (${tag}: ${f4(b1.coverage.p)})`);
  }
  for (const v of voids) clauses.push(`voided cell / run (${v})`);
  finishCompare(checks, voids, rows, true, clauses);
}

function finishCompare(checks, voids, rows, evaluated, clauses = []) {
  say('P1 confirmation: compare');
  say('integrity and validity checks:');
  for (const c of checks) say(c);
  if (evaluated) {
    say('pre-registered comparisons (all four B-PR comparisons and both B1 coverages are binding):');
    for (const r of rows) say(r);
  } else {
    clauses = voids.map((v) => `voided cell / run (${v})`);
  }
  const lifted = clauses.length === 0 && evaluated && rows.length === 6;
  say(`OUTCOME: ${lifted ? 'LIFTED' : 'STANDS'}`);
  for (const c of clauses) say(`  clause that fired: ${c}`);
  if (!lifted && clauses.length === 0) say('  clause that fired: voided cell / run (comparisons could not be evaluated)');
  say('(the meaning of each clause for P1 and for the Class B selection is in stats-p1-confirmation.md section 3)');
  writeFileSync(OUT.compare, `${lines.join('\n')}\n`);
  if (!lifted) process.exitCode = 1;
}

const mode = process.argv[2];
if (mode === 'dry-run') await dryRun();
else if (mode === 'self-test') await selfTest();
else if (mode === 'run') await run();
else if (mode === 'compare') compare();
else {
  process.stderr.write('usage: stats-p1-confirmation.mjs dry-run | self-test | run [--workers N] | compare\n');
  process.exitCode = 2;
}
