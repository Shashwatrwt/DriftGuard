/** Worker thread: runs cells sent by the main thread and posts back the aggregates. */
import { parentPort } from 'node:worker_threads';

import { runCell } from './cell.js';
import type { CellResult } from './cell.js';
import type { CellSpec } from './scenarios.js';

export interface WorkerRequest {
  index: number;
  spec: CellSpec;
}
export interface WorkerResponse {
  index: number;
  result: CellResult;
  seeds: BigUint64Array;
  ms: number;
}

if (parentPort === null) throw new Error('worker.ts must run as a worker thread');
const port = parentPort;
port.on('message', (request: WorkerRequest) => {
  const started = performance.now();
  const { result, seeds } = runCell(request.spec);
  const response: WorkerResponse = {
    index: request.index,
    result,
    seeds,
    ms: performance.now() - started,
  };
  port.postMessage(response);
});
