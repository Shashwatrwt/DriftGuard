/**
 * Worker thread of the coverage check (sim/coverage.ts). Unlike worker.ts it never lets an exception escape: every cell
 * reports `ok` or the error message, so one bad cell does not hide the others.
 */
import { parentPort } from 'node:worker_threads';

import { analyze } from '../src/index.js';
import { Xoshiro128 } from '../src/rng.js';
import { runCell } from './cell.js';
import { engineInput } from './comparators.js';
import { calibrate, dataSeed, generateReplicate } from './dgm.js';
import { MASTER } from './scenarios.js';
import type { CellSpec } from './scenarios.js';

export interface CoverageRequest {
  mode: 'pipeline' | 'scan';
  index: number;
  spec: CellSpec;
}
export interface CoverageResponse {
  index: number;
  ok: boolean;
  /** pipeline: the cell status ('ok' | 'infeasible'); scan: 'scanned' | 'infeasible' | 'skipped'. */
  status: string;
  /** scan only: replicates generated and validated, cases generated, cases omitted (no observation on either side). */
  replicates: number;
  cases: number;
  omitted: number;
  /** First failure, if any (pipeline: the exception; scan: the first invalid replicate). */
  message: string | null;
  /** scan only: number of replicates whose input the engine rejected. */
  invalid: number;
  ms: number;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Generates every replicate of the cell's real data stream and has the engine validate each one (B1 only). */
function scan(spec: CellSpec): Omit<CoverageResponse, 'index' | 'ms'> {
  const base = { ok: true, replicates: 0, cases: 0, omitted: 0, message: null, invalid: 0 };
  if (spec.kind === 'shared' || spec.kind === 'multi') return { ...base, status: 'skipped' };
  const cal = calibrate(spec.shape, spec.scale, spec.r, spec.deltaRatio * spec.delta);
  if (!cal.feasible) return { ...base, status: 'infeasible' };
  let first: string | null = null;
  let invalid = 0;
  let cases = 0;
  for (let rep = 0; rep < spec.S; rep++) {
    const rng = Xoshiro128.fromHex(dataSeed(MASTER, spec.id, rep, 'data'));
    const replicate = generateReplicate(
      rng,
      `${spec.id}:${String(rep)}`,
      spec.shape,
      spec.scale,
      spec.n,
      spec.r,
      cal,
    );
    cases += replicate.cases.length;
    const result = analyze(engineInput(replicate, spec.scale, spec.delta), { method: 'b1' });
    if (!result.ok) {
      invalid++;
      first ??= `replicate ${String(rep)}: ${JSON.stringify(result.error)}`;
    }
  }
  return {
    ok: invalid === 0,
    status: 'scanned',
    replicates: spec.S,
    cases,
    omitted: spec.S * spec.n - cases,
    message: first,
    invalid,
  };
}

function handle(request: CoverageRequest): Omit<CoverageResponse, 'index' | 'ms'> {
  if (request.mode === 'scan') return scan(request.spec);
  const { result } = runCell(request.spec);
  return {
    ok: true,
    status: result.status,
    replicates: 0,
    cases: 0,
    omitted: 0,
    message: null,
    invalid: 0,
  };
}

if (parentPort === null) throw new Error('coverage-worker.ts must run as a worker thread');
const port = parentPort;
port.on('message', (request: CoverageRequest) => {
  const started = performance.now();
  let body: Omit<CoverageResponse, 'index' | 'ms'>;
  try {
    body = handle(request);
  } catch (error) {
    body = {
      ok: false,
      status: 'exception',
      replicates: 0,
      cases: 0,
      omitted: 0,
      message: message(error),
      invalid: 0,
    };
  }
  const response: CoverageResponse = {
    index: request.index,
    ...body,
    ms: performance.now() - started,
  };
  port.postMessage(response);
});
