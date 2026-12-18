/**
 * Performance run against the budget of docs/STATS_SPEC.md §14: single call, one core, warm (3 discarded calls),
 * p95 over `--calls` timed calls (default 30). NOT part of CI. The result depends on machine state, so the power state
 * is "unverified" unless the owner confirms it: pass `--power "<what the owner confirmed>"`.
 *
 *   node --expose-gc --import tsx sim/perf.ts [--calls 30] [--power "mains, idle, ..."] [--out file]
 */
import { writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';

import { unwrap } from '@driftguard/core';

import { analyze } from '../src/index.js';
import { bcaFit, pairedT, prepare, tangoFit } from '../src/internal.js';
import { calibrate, dataSeed, generateReplicate } from './dgm.js';
import { engineInput } from './comparators.js';
import { Xoshiro128 } from '../src/internal.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
}

const CALLS = Number(arg('calls') ?? 30);
const POWER = arg('power') ?? 'unverified';
const DELTA = 0.05;
const lines: string[] = [];
const say = (s = ''): void => {
  lines.push(s);
  process.stdout.write(`${s}\n`);
};

function input(n: number, r: number) {
  const cal = calibrate('base', 'binary', r, 0);
  const rng = Xoshiro128.fromHex(dataSeed('stats-perf', `n${String(n)}r${String(r)}`, 0, 'data'));
  return engineInput(
    generateReplicate(rng, `perf:${String(n)}`, 'base', 'binary', n, r, cal),
    'binary',
    DELTA,
  );
}

function time(fn: () => void, calls: number): { p50: number; p95: number; max: number } {
  for (let i = 0; i < 3; i++) fn();
  const samples: number[] = [];
  for (let i = 0; i < calls; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const at = (q: number): number =>
    samples[Math.min(samples.length - 1, Math.ceil(q * samples.length) - 1)] ?? 0;
  return { p50: at(0.5), p95: at(0.95), max: samples[samples.length - 1] ?? 0 };
}

/** Keeps the B0 loop from being optimised away. */
let sink = 0;
function measure(
  path: string,
  n: number,
  budgetMs: number | null,
  fn: () => void,
  calls = CALLS,
): void {
  const t = time(fn, calls);
  const verdict = budgetMs === null ? '' : t.p95 <= budgetMs ? 'within budget' : 'OVER BUDGET';
  say(
    `${path.padEnd(34)} n=${String(n).padStart(6)}  p50 ${t.p50.toFixed(2).padStart(10)} ms  p95 ${t.p95.toFixed(2).padStart(10)} ms  max ${t.max.toFixed(2).padStart(10)} ms  budget ${budgetMs === null ? 'n/a' : `${String(budgetMs)} ms`}  ${verdict}`,
  );
}

const cpu = cpus();
say('DriftGuard S1 performance run (spec §14)');
say(`date (UTC): ${new Date().toISOString()}`);
say(
  `node ${process.version}; ${platform()} ${release()} ${arch()}; cpu ${cpu[0]?.model ?? 'unknown'} x${String(cpu.length)}; RAM ${(totalmem() / 2 ** 30).toFixed(1)} GiB`,
);
say(`power / idle / thermal state: ${POWER}`);
say(
  `timed calls per row: ${String(CALLS)} (after 3 discarded warm-up calls); one core, one call at a time`,
);
say('');

const BUDGET: Record<number, { analysis: number; analyze: number; bca: number | null }> = {
  200: { analysis: 1, analyze: 5, bca: 50 },
  5000: { analysis: 5, analyze: 50, bca: 1000 },
  100000: { analysis: 50, analyze: 500, bca: 20000 },
};

const SIZES = (arg('sizes') ?? '200,5000,100000').split(',').map(Number);
for (const n of SIZES) {
  const budget = BUDGET[n];
  if (budget === undefined) continue;
  const b = input(n, 3);
  const a = unwrap(prepare(b));
  const classA = unwrap(prepare(input(n, 1)));
  measure('B0 (analysis only)', n, budget.analysis, () => {
    let s = 0;
    for (const v of a.d) s += v;
    sink += s / a.d.length > -DELTA ? 1 : 0;
  });
  measure('B1 (analysis only)', n, budget.analysis, () => void pairedT(a.d, DELTA, 0.05));
  measure(
    'M2a Tango (analysis only)',
    n,
    budget.analysis,
    () => void tangoFit(classA.d, DELTA, 0.05),
  );
  measure(
    'analyze incl. Zod, B1 path',
    n,
    budget.analyze,
    () => void unwrap(analyze(b, { method: 'b1' })),
  );
  measure(
    'M1 BCa, B = 4000 (incl. Zod)',
    n,
    budget.bca,
    () => void unwrap(analyze(b, { method: 'bca' })),
    n >= 100000 ? Math.min(CALLS, 10) : CALLS,
  );
  // heap: growth of heapUsed over one BCa fit, without a collection in between (an upper-bound proxy for peak extra heap)
  const gc = (globalThis as { gc?: () => void }).gc;
  if (gc !== undefined) {
    gc();
    const before = process.memoryUsage();
    void bcaFit(a.d, 4000, 'ab'.repeat(32), 0.05);
    const after = process.memoryUsage();
    const growth =
      (after.heapUsed + after.arrayBuffers - before.heapUsed - before.arrayBuffers) / 2 ** 20;
    say(
      `BCa heap + array-buffer growth over one fit, n=${String(n)}: ${growth.toFixed(1)} MiB (budget 64 MiB at n = 100000)`,
    );
  } else {
    say('BCa heap growth: not measured (run with node --expose-gc)');
  }
  say('');
}
say(
  'Note: BCa at n = 100000 uses 10 timed calls instead of 30 (each call is seconds long); the p95 of 10 samples is the maximum.',
);
say(
  'A "within budget" label is a comparison with the §14 proposal on this machine and state only; it is not a guarantee.',
);

const out = arg('out');
if (out !== undefined) writeFileSync(out, `${lines.join('\n')}\n`);
if (sink < 0) throw new Error('unreachable');
