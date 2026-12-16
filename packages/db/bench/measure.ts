import type { Database } from '../src/index.js';
import { must } from './must.js';
import type { Call, OrgPool, QueryDef, QueryId } from './queries.js';

export type SampleSet = Map<QueryId, number[]>;

export interface OrgChoice {
  /** 'large': always this org. 'small': a random org of the list per sample. */
  kind: 'large' | 'small';
  large: OrgPool;
  small: OrgPool[];
}

function shuffle<T>(xs: T[], rng: () => number): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [xs[i], xs[j]] = [xs[j] as T, xs[i] as T];
  }
  return xs;
}

const poolFor = (c: OrgChoice, rng: () => number): OrgPool =>
  c.kind === 'large'
    ? c.large
    : must(c.small[Math.floor(rng() * c.small.length)], 'small org pool');

async function timeCall(db: Database, call: Call): Promise<number> {
  const t0 = performance.now();
  await db.withTenant(call.org, (r) => call.run(r));
  return performance.now() - t0;
}

/**
 * Client-observed wall time of `db.withTenant(org, repos => repos.<method>(...))`: BEGIN, set_config, the
 * query and COMMIT, as driftguard_app, concurrency 1. Each round runs every query once, in a seeded random
 * order, so slow drift (thermal state, other load) hits every query equally. Warm-up rounds are discarded.
 */
export async function sampleQueries(
  db: Database,
  defs: readonly QueryDef[],
  choice: OrgChoice,
  rounds: number,
  warmupRounds: number,
  rng: () => number,
  progress?: (done: number, total: number) => void,
): Promise<SampleSet> {
  const out: SampleSet = new Map(defs.map((d) => [d.id, []]));
  const total = rounds + warmupRounds;
  for (let round = 0; round < total; round++) {
    for (const def of shuffle([...defs], rng)) {
      const ms = await timeCall(db, def.make(poolFor(choice, rng), rng));
      if (round >= warmupRounds) must(out.get(def.id), 'sample list').push(ms);
    }
    progress?.(round + 1, total);
  }
  return out;
}

/** Concurrency `workers`: each worker draws calls for one query until `rounds` samples exist in total. */
export async function sampleConcurrent(
  db: Database,
  def: QueryDef,
  choice: OrgChoice,
  samples: number,
  workers: number,
  rng: () => number,
): Promise<number[]> {
  const out: number[] = [];
  let remaining = samples;
  const worker = async (): Promise<void> => {
    while (remaining > 0) {
      remaining--;
      out.push(await timeCall(db, def.make(poolFor(choice, rng), rng)));
    }
  };
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return out;
}

/** Times one call (used by the experiments, which build their own calls). */
export const timeOnce = timeCall;
