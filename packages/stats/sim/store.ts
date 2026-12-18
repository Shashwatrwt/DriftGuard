/**
 * Resumable stage execution. Each finished cell is appended to `<out>.partial` the moment it exists, so an interrupted
 * run continues without redoing finished cells. When every cell is done the final `<out>` is assembled in cell order and
 * the partial file is removed. The cell lines, and therefore the digest, are identical whether or not the run was
 * interrupted; only the header (which lists every session's provenance) differs.
 *
 * A resume is refused when the cell list or the result-producing code differs from the one that started the file
 * (a result computed by other code must not be mixed in), unless `force` is set.
 */
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';

import { canonicalJson } from '@driftguard/core';

import { ENGINE_VERSION } from '../src/index.js';
import { checkSeeds, cellListSha256, digestOf, headerLine, runCells } from './runner.js';
import type { CellOutcome, RunOptions } from './runner.js';
import type { Provenance } from './provenance.js';
import type { CellSpec } from './scenarios.js';

export class StoppedEarly extends Error {
  constructor(public readonly finished: number) {
    super(`stopped after ${String(finished)} new cells (test hook); the partial file keeps them`);
  }
}

export interface StageOptions {
  out: string;
  tier: string;
  stage: number | null;
  workers: number;
  provenance: Provenance;
  /** Test hook: abort after this many NEWLY computed cells, leaving the partial file behind. */
  stopAfter?: number;
  force?: boolean;
  progress?: RunOptions['progress'];
}

export interface StageResult {
  cellsSha256: string;
  cells: number;
  resumedCells: number;
  computedCells: number;
  seedsChecked: number;
  seedCollisions: number;
  finalPath: string;
  msPerCell: number[];
}

interface PartialHeader {
  type: 'partial-header';
  format: string;
  engine: string;
  tier: string;
  stage: number | null;
  cells: number;
  cellListSha256: string;
  codeSha256: string;
}

const b64 = (seeds: BigUint64Array): string =>
  Buffer.from(seeds.buffer, seeds.byteOffset, seeds.byteLength).toString('base64');
function fromB64(text: string): BigUint64Array {
  const buf = Buffer.from(text, 'base64');
  return new BigUint64Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

function parseJson(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null; // a truncated last line from an interrupted write
  }
}

export async function runStage(
  cells: readonly CellSpec[],
  options: StageOptions,
): Promise<StageResult> {
  const partialPath = `${options.out}.partial`;
  const expected: PartialHeader = {
    type: 'partial-header',
    format: 'stats-sim-raw-v2',
    engine: ENGINE_VERSION,
    tier: options.tier,
    stage: options.stage,
    cells: cells.length,
    cellListSha256: cellListSha256(cells),
    codeSha256: options.provenance.codeSha256,
  };

  const done = new Map<number, CellOutcome>();
  const sessions: Provenance[] = [];
  if (existsSync(partialPath)) {
    const rows = readFileSync(partialPath, 'utf8')
      .split('\n')
      .filter((l) => l.length > 0)
      .map(parseJson)
      .filter((r): r is Record<string, unknown> => r !== null);
    const header = rows[0];
    if (header?.type !== 'partial-header')
      throw new Error(`${partialPath}: not a partial run file`);
    const mismatch = (Object.keys(expected) as (keyof PartialHeader)[]).filter(
      (k) => header[k] !== expected[k],
    );
    if (mismatch.length > 0 && options.force !== true) {
      throw new Error(
        `${partialPath} was started with a different ${mismatch.join(', ')}; refusing to resume (delete the file, or pass --force-resume if you accept mixing code versions)`,
      );
    }
    for (const row of rows.slice(1)) {
      if (row.type === 'session') sessions.push(row.provenance as Provenance);
      if (row.type === 'cell') {
        const index = row.index as number;
        done.set(index, {
          id: row.id as string,
          line: row.line as string,
          seeds: fromB64(row.seeds as string),
          ms: row.ms as number,
        });
      }
    }
  } else {
    writeFileSync(partialPath, `${canonicalJson(expected)}\n`);
  }
  sessions.push(options.provenance);
  appendFileSync(
    partialPath,
    `${canonicalJson({ type: 'session', provenance: options.provenance })}\n`,
  );

  const resumedCells = done.size;
  let computed = 0;
  const outcomes = await runCells(cells, {
    workers: options.workers,
    done,
    ...(options.progress === undefined ? {} : { progress: options.progress }),
    onResult: (index, outcome) => {
      appendFileSync(
        partialPath,
        `${canonicalJson({ type: 'cell', index, id: outcome.id, line: outcome.line, seeds: b64(outcome.seeds), ms: outcome.ms })}\n`,
      );
      computed++;
      if (options.stopAfter !== undefined && computed >= options.stopAfter)
        throw new StoppedEarly(computed);
    },
  });

  const cellLines = outcomes.map((o) => o.line);
  const seedCheck = checkSeeds(outcomes.map((o) => o.seeds));
  const header = headerLine(options.tier, cells, {
    stage: options.stage,
    cellListSha256: expected.cellListSha256,
    codeSha256: expected.codeSha256,
    cellsSha256: digestOf(cellLines),
    sessions,
    resumedCells,
    seedsChecked: seedCheck.checked,
    seedCollisions: seedCheck.collisions,
  });
  const tmp = `${options.out}.tmp`;
  writeFileSync(tmp, `${[header, ...cellLines].join('\n')}\n`);
  renameSync(tmp, options.out);
  unlinkSync(partialPath);
  return {
    cellsSha256: digestOf(cellLines),
    cells: cells.length,
    resumedCells,
    computedCells: computed,
    seedsChecked: seedCheck.checked,
    seedCollisions: seedCheck.collisions,
    finalPath: options.out,
    msPerCell: outcomes.map((o) => o.ms),
  };
}
