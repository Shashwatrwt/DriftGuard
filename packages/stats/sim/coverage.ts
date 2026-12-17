/**
 * Coverage check: every cell of both declared stages (all 524 shapes) must run without an exception.
 *
 *   node --import tsx sim/coverage.ts [--S 4] [--workers 1] [--heap-mb 512] [--scan-inputs] [--only <id substring>] [--log file]
 *
 * Default (pipeline): every cell of stageGrid(1) and stageGrid(2) is run through the real cell code (generation, all
 * comparators, the checks) with S cut to a tiny number (its first S replicates are the first S replicates of the real
 * run: same cell id, same data seeds). It finds code paths that were never executed. It cannot find rare events.
 *
 * --scan-inputs: for every cell that draws attempts through generateReplicate (all kinds except G5 shared and G6
 * multi), generates EVERY replicate of the real run (real S, same seeds) and has the engine validate it (B1 only).
 * The engine has two error returns (invalid input, method not applicable); this finds every replicate of the planned
 * data stream the engine would reject, in minutes instead of hours. G5/G6 build their cases from non-null sides
 * (their types forbid null), so they cannot produce the failure that crashed Stage 1.
 *
 * Exit status 1 if any cell throws or any replicate is rejected. Not part of `pnpm test` (minutes of compute).
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

import type { CoverageRequest, CoverageResponse } from './coverage-worker.js';
import { stageGrid } from './scenarios.js';
import type { CellSpec } from './scenarios.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
}
const flag = (name: string): boolean => process.argv.includes(`--${name}`);
/** V8 old-generation limit of each worker thread, in MiB. */
const HEAP_MB = Number(arg('heap-mb') ?? 512);

const LOG = arg('log');
const MiB = 1024 * 1024;
/** A cell whose completion raises the process's peak RSS by more than this is flagged (JUMP). */
const JUMP_MIB = 100;

/** Writes a line to stdout and, synchronously, to the log file, so a kill leaves every line written so far. */
function say(text = ''): void {
  process.stdout.write(`${text}\n`);
  if (LOG !== undefined) appendFileSync(LOG, `${text}\n`);
}

/** A response plus the process-wide memory after the cell (with --workers 1 that is the cell's own footprint). */
type Timed = CoverageResponse & { maxRssMiB: number; rssMiB: number; jumpMiB: number };

/** Every cell of both stages at its declared S, in declared order. */
export function allStageCells(): CellSpec[] {
  return [...stageGrid(1), ...stageGrid(2)];
}

/** The same cells with S cut to `S` (the cell id, and so the data seeds, are unchanged). */
export function tinyCells(cells: readonly CellSpec[], S: number): CellSpec[] {
  return cells.map((c) => ({
    ...c,
    S,
    ...(c.bcaReps === undefined ? {} : { bcaReps: Math.min(c.bcaReps, S) }),
  }));
}

function runAll(
  mode: CoverageRequest['mode'],
  cells: readonly CellSpec[],
  workers: number,
): Promise<Timed[]> {
  const results = new Array<Timed | undefined>(cells.length).fill(undefined);
  let previousPeak = process.resourceUsage().maxRSS / 1024;
  return new Promise((resolve, reject) => {
    let next = 0;
    let finished = 0;
    const pool: Worker[] = [];
    const dispatch = (w: Worker): void => {
      const index = next++;
      const spec = cells[index];
      if (spec === undefined) return;
      say(`start ${spec.id} ${mode}`);
      const request: CoverageRequest = { mode, index, spec };
      w.postMessage(request);
    };
    for (let k = 0; k < Math.min(workers, cells.length); k++) {
      const w = new Worker(new URL('./coverage-worker.ts', import.meta.url), {
        execArgv: ['--import', 'tsx'],
        // Hard V8 heap cap per worker: a heap blow-up fails that worker (ERR_WORKER_OUT_OF_MEMORY) instead of the VM.
        resourceLimits: { maxOldGenerationSizeMb: HEAP_MB, maxYoungGenerationSizeMb: 32 },
      });
      pool.push(w);
      w.on('message', (res: CoverageResponse) => {
        const peak = process.resourceUsage().maxRSS / 1024;
        const timed: Timed = {
          ...res,
          maxRssMiB: peak,
          rssMiB: process.memoryUsage().rss / MiB,
          jumpMiB: peak - previousPeak,
        };
        previousPeak = peak;
        results[res.index] = timed;
        finished++;
        say(
          `done ${cells[res.index]?.id ?? '?'} ${mode} ok=${String(res.ok)} ms=${res.ms.toFixed(0)} max-rss=${peak.toFixed(0)}MiB rss=${timed.rssMiB.toFixed(0)}MiB${timed.jumpMiB > JUMP_MIB ? ` JUMP +${timed.jumpMiB.toFixed(0)}MiB` : ''}`,
        );
        if (next < cells.length) dispatch(w);
        else if (finished === cells.length) {
          for (const p of pool) void p.terminate();
          resolve(results.map((r, i) => r ?? failMissing(i)));
        }
      });
      w.on('error', (error) => {
        for (const p of pool) void p.terminate();
        reject(error instanceof Error ? error : new Error('coverage worker failed'));
      });
      dispatch(w);
    }
  });
}

function failMissing(index: number): Timed {
  return {
    maxRssMiB: 0,
    rssMiB: 0,
    jumpMiB: 0,
    index,
    ok: false,
    status: 'missing',
    replicates: 0,
    cases: 0,
    omitted: 0,
    message: 'no response',
    invalid: 0,
    ms: 0,
  };
}

function report(
  title: string,
  cells: readonly CellSpec[],
  results: readonly Timed[],
  scanMode: boolean,
): number {
  say(`== ${title}`);
  const groups = [...new Set(cells.map((c) => c.group))];
  let failures = 0;
  for (const group of groups) {
    let count = 0;
    let ok = 0;
    let infeasible = 0;
    let skipped = 0;
    let reps = 0;
    let omitted = 0;
    let invalid = 0;
    let maxRss = 0;
    let firstJump = '';
    cells.forEach((c, i) => {
      if (c.group !== group) return;
      const r = results[i];
      if (r === undefined) return;
      count++;
      maxRss = Math.max(maxRss, r.maxRssMiB);
      if (firstJump === '' && r.jumpMiB > JUMP_MIB)
        firstJump = `${c.id} (+${r.jumpMiB.toFixed(0)}MiB)`;
      if (r.ok) ok++;
      else failures++;
      if (r.status === 'infeasible') infeasible++;
      if (r.status === 'skipped') skipped++;
      reps += r.replicates;
      omitted += r.omitted;
      invalid += r.invalid;
    });
    const extra = scanMode
      ? ` replicates=${String(reps)} omitted-cases=${String(omitted)} invalid-replicates=${String(invalid)} skipped=${String(skipped)}`
      : '';
    say(
      `  ${group.padEnd(5)} cells=${String(count).padStart(3)} ok=${String(ok).padStart(3)} failed=${String(count - ok).padStart(3)} infeasible=${String(infeasible)} max-rss=${maxRss.toFixed(0)}MiB first-jump=${firstJump === '' ? 'none' : firstJump}${extra}`,
    );
  }
  cells.forEach((c, i) => {
    const r = results[i];
    if (r !== undefined && !r.ok)
      say(`  FAIL ${String(i)} ${c.id} S=${String(c.S)}: ${r.message ?? r.status}`);
  });
  say(`  total failed cells: ${String(failures)}`);
  return failures;
}

async function main(): Promise<void> {
  if (LOG !== undefined) writeFileSync(LOG, '');
  const workers = Number(arg('workers') ?? 1);
  const S = Number(arg('S') ?? 4);
  const only = arg('only');
  const all = allStageCells().filter((c) => only === undefined || c.id.includes(only));
  say(
    `coverage check: ${String(all.length)} cells (Stage 1 ${String(stageGrid(1).length)} + Stage 2 ${String(stageGrid(2).length)}), workers=${String(workers)}, node ${process.version}`,
  );
  const started = performance.now();
  let failures = 0;

  const tiny = tinyCells(all, S);
  const pipeline = await runAll('pipeline', tiny, workers);
  failures += report(
    `pipeline: every cell through the real cell code at S = ${String(S)}`,
    tiny,
    pipeline,
    false,
  );
  say(`  wall seconds: ${((performance.now() - started) / 1000).toFixed(1)}`);

  if (flag('scan-inputs')) {
    const t = performance.now();
    const scanned = await runAll('scan', all, workers);
    failures += report(
      'scan-inputs: every replicate of the real data stream, validated by the engine (B1)',
      all,
      scanned,
      true,
    );
    say(`  wall seconds: ${((performance.now() - t) / 1000).toFixed(1)}`);
  }

  say(failures === 0 ? 'RESULT: PASS' : `RESULT: FAIL (${String(failures)} failing cells)`);
  process.exitCode = failures === 0 ? 0 : 1;
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href
) {
  void main();
}
