/**
 * Runs a list of cells inline (one worker) or on worker threads, and serialises the results canonically. The output
 * depends only on the cell list: cells are sorted by index before writing, every number is produced by seeded
 * generators, and no timing or machine data enters a cell line (timings are returned separately).
 *
 * Resumable: cells already finished (`done`) are not recomputed, and every new result is handed to `onResult` as soon
 * as it exists, so a caller can persist it. The digest (`sha256`) covers the cell lines only: provenance, which
 * legitimately differs between runs (worker count, resumed sessions), lives in the header and is outside the digest.
 */
import { Worker } from 'node:worker_threads';

import { canonicalJson, sha256Hex } from '@driftguard/core';

import { ENGINE_VERSION } from '../src/index.js';
import { runCell } from './cell.js';
import type { CellResult } from './cell.js';
import type { CellSpec } from './scenarios.js';
import type { WorkerResponse } from './worker.js';

export interface CellOutcome {
  id: string;
  /** Canonical JSON of the CellResult: exactly the line written to the output file. */
  line: string;
  /** First 8 bytes of every BCa seed (whole-run distinctness check V3); never written to the output file. */
  seeds: BigUint64Array;
  ms: number;
}

export interface GridRun {
  results: CellResult[];
  /** JSONL: one header line then one line per cell, in cell order. */
  lines: string[];
  cellLines: string[];
  /** SHA-256 of the cell lines (joined by newlines, with a trailing newline): the determinism digest (C7). */
  sha256: string;
  msPerCell: number[];
  seedCollisions: number;
  seedsChecked: number;
}

export interface RunOptions {
  workers: number;
  /** Finished cells by index (resume). They are returned unchanged and not recomputed. */
  done?: ReadonlyMap<number, CellOutcome>;
  /** Called once per newly computed cell, in completion order. May throw to abort the run (workers are terminated). */
  onResult?: (index: number, outcome: CellOutcome) => void;
  progress?: (finished: number, total: number, id: string, ms: number) => void;
}

export function headerLine(
  tier: string,
  cells: readonly CellSpec[],
  extra: Record<string, unknown> = {},
): string {
  return canonicalJson({
    type: 'header',
    engine: ENGINE_VERSION,
    tier,
    cells: cells.length,
    format: 'stats-sim-raw-v2',
    ...extra,
  });
}

export function cellListSha256(cells: readonly CellSpec[]): string {
  return sha256Hex(canonicalJson(cells));
}

export function checkSeeds(all: readonly BigUint64Array[]): {
  collisions: number;
  checked: number;
} {
  const total = all.reduce((a, s) => a + s.length, 0);
  const merged = new BigUint64Array(total);
  let at = 0;
  for (const s of all) {
    merged.set(s, at);
    at += s.length;
  }
  merged.sort();
  let collisions = 0;
  for (let i = 1; i < merged.length; i++) if (merged[i] === merged[i - 1]) collisions++;
  return { collisions, checked: total };
}

function toOutcome(result: CellResult, seeds: BigUint64Array, ms: number): CellOutcome {
  return { id: result.id, line: canonicalJson(result), seeds, ms };
}

/** Computes every cell not in `done`; returns all outcomes in cell order. */
export async function runCells(
  cells: readonly CellSpec[],
  options: RunOptions,
): Promise<CellOutcome[]> {
  const outcomes = new Array<CellOutcome | undefined>(cells.length).fill(undefined);
  const todo: number[] = [];
  cells.forEach((_, index) => {
    const finished = options.done?.get(index);
    if (finished === undefined) todo.push(index);
    else outcomes[index] = finished;
  });
  let finishedCount = cells.length - todo.length;
  const record = (index: number, outcome: CellOutcome): void => {
    outcomes[index] = outcome;
    options.onResult?.(index, outcome);
    options.progress?.(++finishedCount, cells.length, outcome.id, outcome.ms);
  };

  if (options.workers <= 1) {
    for (const index of todo) {
      const spec = cells[index];
      if (spec === undefined) continue;
      const started = performance.now();
      const run = runCell(spec);
      record(index, toOutcome(run.result, run.seeds, performance.now() - started));
    }
  } else if (todo.length > 0) {
    await new Promise<void>((resolve, reject) => {
      let next = 0;
      let running = 0;
      let settled = false;
      const pool: Worker[] = [];
      const finish = (error?: unknown): void => {
        if (settled) return;
        settled = true;
        for (const w of pool) void w.terminate();
        if (error === undefined) resolve();
        else reject(error instanceof Error ? error : new Error('simulation worker failed'));
      };
      const dispatch = (w: Worker): void => {
        // Cell order must not matter: results are re-sorted by index.
        const index = todo[next++];
        const spec = index === undefined ? undefined : cells[index];
        if (index === undefined || spec === undefined) return;
        running++;
        w.postMessage({ index, spec });
      };
      for (let k = 0; k < Math.min(options.workers, todo.length); k++) {
        const w = new Worker(new URL('./worker.ts', import.meta.url), {
          execArgv: ['--import', 'tsx'],
        });
        pool.push(w);
        w.on('message', (res: WorkerResponse) => {
          if (settled) return;
          running--;
          try {
            record(res.index, toOutcome(res.result, res.seeds, res.ms));
          } catch (error) {
            finish(error);
            return;
          }
          if (next < todo.length) dispatch(w);
          else if (running === 0) finish();
        });
        w.on('error', finish);
        dispatch(w);
      }
    });
  }

  return outcomes.map((o, i) => {
    if (o === undefined) throw new Error(`cell ${String(i)} produced no result`);
    return o;
  });
}

export function digestOf(cellLines: readonly string[]): string {
  return sha256Hex(`${cellLines.join('\n')}\n`);
}

export async function runGrid(
  tier: string,
  cells: readonly CellSpec[],
  workers: number,
  progress?: RunOptions['progress'],
): Promise<GridRun> {
  const outcomes = await runCells(cells, {
    workers,
    ...(progress === undefined ? {} : { progress }),
  });
  const cellLines = outcomes.map((o) => o.line);
  const seedCheck = checkSeeds(outcomes.map((o) => o.seeds));
  return {
    results: cellLines.map((l) => JSON.parse(l) as CellResult),
    lines: [headerLine(tier, cells), ...cellLines],
    cellLines,
    sha256: digestOf(cellLines),
    msPerCell: outcomes.map((o) => o.ms),
    seedCollisions: seedCheck.collisions,
    seedsChecked: seedCheck.checked,
  };
}
