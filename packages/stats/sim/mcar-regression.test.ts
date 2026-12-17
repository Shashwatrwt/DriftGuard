import { describe, expect, it } from 'vitest';

import { Xoshiro128 } from '../src/rng.js';
import { evaluateReplicate } from './comparators.js';
import { calibrate, dataSeed, generateReplicate } from './dgm.js';
import { fullGrid, MASTER } from './scenarios.js';

/**
 * Stage 1 crashed in this cell, replicate 8192, case 25: with MCAR dropping, all 3 + 3 attempts of one case were dropped,
 * so the generator emitted a case with no observation on either side. A real Q5 row set (full outer join of SCORED rows)
 * never contains such a case, and the engine rightly rejects it ("both sides are null"). The harness must not emit it.
 */
const CELL_ID = 'G3:mcar:binary:n30:r3:d0:e0p05';
const REPLICATE = 8192;
const CASE_INDEX = 25;

function replay(): ReturnType<typeof generateReplicate> {
  const spec = fullGrid().find((c) => c.id === CELL_ID);
  if (spec === undefined) throw new Error(`cell ${CELL_ID} not in the grid`);
  const cal = calibrate(spec.shape, spec.scale, spec.r, spec.deltaRatio * spec.delta);
  const rng = Xoshiro128.fromHex(dataSeed(MASTER, spec.id, REPLICATE, 'data'));
  return generateReplicate(
    rng,
    `${spec.id}:${String(REPLICATE)}`,
    spec.shape,
    spec.scale,
    spec.n,
    spec.r,
    cal,
  );
}

describe('MCAR generator never emits a case that has no observation on either side', () => {
  it('the recorded crash replicate (G3 mcar n = 30, replicate 8192) contains no both-null case and is analysable', () => {
    const rep = replay();
    expect(() => evaluateReplicate(rep, 'binary', 0.05, ['b1'], false)).not.toThrow();
    expect(rep.cases.some((c) => c.baseline === null && c.candidate === null)).toBe(false);
    // the dropped case is simply absent, as it would be from a full outer join of scored rows
    expect(rep.cases.some((c) => c.caseId.endsWith(`:${String(CASE_INDEX)}`))).toBe(false);
    expect(rep.cases).toHaveLength(29);
  });

  it('cases that lose only one side are kept (they are unpaired rows, which Q5 does return)', () => {
    const spec = fullGrid().find((c) => c.id === CELL_ID);
    if (spec === undefined) throw new Error('missing cell');
    const cal = calibrate(spec.shape, spec.scale, spec.r, 0);
    let oneSided = 0;
    for (let rep = 0; rep < 300; rep++) {
      const rng = Xoshiro128.fromHex(dataSeed(MASTER, spec.id, rep, 'data'));
      const r = generateReplicate(
        rng,
        `x:${String(rep)}`,
        spec.shape,
        spec.scale,
        spec.n,
        spec.r,
        cal,
      );
      oneSided += r.cases.filter((c) => (c.baseline === null) !== (c.candidate === null)).length;
    }
    expect(oneSided).toBeGreaterThan(0);
  });
});
