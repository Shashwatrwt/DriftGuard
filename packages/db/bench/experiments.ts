import pg from 'pg';

import { createDatabase } from '../src/index.js';
import type { Database } from '../src/index.js';
import { attemptChunkRows } from '../src/limits.js';
import { sqlUuidV7, uuidv7From } from './ids.js';
import { must } from './must.js';
import type { OrgPool, QueryDef } from './queries.js';
import { byId } from './queries.js';
import { createCatalog, tenantTx, vacuumAnalyze } from './seed.js';
import { fmtSummary, percentile, summarize } from './stats.js';
import type { Summary } from './stats.js';
import type { Urls } from './container.js';
import type { Report } from './report.js';

/** An unnamed thing to time: `make` draws parameters, then returns the function that is timed. */
export interface Item {
  key: string;
  make: (rng: () => number) => () => Promise<unknown>;
}

function shuffle<T>(xs: T[], rng: () => number): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [xs[i], xs[j]] = [xs[j] as T, xs[i] as T];
  }
  return xs;
}

/** Interleaved sampling of several items (same drift for all). Warm-up rounds are discarded. */
export async function sampleItems(
  items: readonly Item[],
  rounds: number,
  warmup: number,
  rng: () => number,
): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>(items.map((i) => [i.key, []]));
  for (let round = 0; round < rounds + warmup; round++) {
    for (const item of shuffle([...items], rng)) {
      const fn = item.make(rng);
      const t0 = performance.now();
      await fn();
      const ms = performance.now() - t0;
      if (round >= warmup) must(out.get(item.key), 'sample list').push(ms);
    }
  }
  return out;
}

export const repoItem = (db: Database, def: QueryDef, pool: OrgPool, key = def.id): Item => ({
  key,
  make: (rng) => {
    const call = def.make(pool, rng);
    return () => db.withTenant(call.org, (r) => call.run(r));
  },
});

/**
 * Variant (c) of the index decision: the repository's Q4 SQL (copied from the captured statement) with one added
 * predicate, results.scorer_kind = 'check', which lets the planner use the existing partial unique index
 * (org_id, attempt_id, check_name) WHERE scorer_kind = 'check'. Bench-local SQL: the repository is NOT changed.
 */
export const Q4_SCORER_KIND_SQL = `select "cases"."id" as case_id, avg("results"."score") as mean, count(*)::int as n_repeats
from "results"
inner join "run_attempts" on ("run_attempts"."org_id" = "results"."org_id" and "run_attempts"."id" = "results"."attempt_id")
inner join "cases" on ("cases"."org_id" = "run_attempts"."org_id" and "cases"."id" = "run_attempts"."case_id")
where ("results"."org_id" = $1 and "run_attempts"."run_id" = $2 and "results"."check_name" = $3
  and "results"."status" = 'ok' and "results"."scorer_kind" = 'check' and "cases"."gate_mode" = 'statistical')
group by "cases"."id" order by "cases"."id" asc`;

export const q4ScorerKindItem = (
  appPool: pg.Pool,
  pool: OrgPool,
  key = 'Q4+scorer_kind',
): Item => ({
  key,
  make: (rng) => {
    const run = pool.bigRuns[Math.floor(rng() * pool.bigRuns.length)];
    const check = pool.checks[Math.floor(rng() * pool.checks.length)];
    if (run === undefined || check === undefined) throw new Error('empty parameter pool');
    return () =>
      tenantTx(appPool, pool.orgId, (c) =>
        c.query(Q4_SCORER_KIND_SQL, [pool.orgId, run.id, check]),
      );
  },
});

/** The variant must return exactly what scores.perCase returns, or its timing means nothing. */
export async function assertVariantEquivalent(
  db: Database,
  appPool: pg.Pool,
  pool: OrgPool,
  runs = 3,
): Promise<string> {
  for (let i = 0; i < runs; i++) {
    const run = pool.bigRuns[(i * 7) % pool.bigRuns.length];
    const check = pool.checks[i % pool.checks.length];
    if (run === undefined || check === undefined) throw new Error('empty parameter pool');
    const repo = await db.withTenant(pool.orgId, (r) => r.scores.perCase(run.id, check));
    const raw = await tenantTx(appPool, pool.orgId, (c) =>
      c.query<{ case_id: string; mean: number; n_repeats: number }>(Q4_SCORER_KIND_SQL, [
        pool.orgId,
        run.id,
        check,
      ]),
    );
    // Case ids and repeat counts must match exactly. avg(double precision) sums in plan order, so two plans may
    // differ in the last bits of the mean (floating-point addition is not associative): compare with 1e-9.
    const a = repo.map((x) => [x.caseId, x.mean, x.nRepeats] as const);
    const b = raw.rows.map((x) => [x.case_id, x.mean, x.n_repeats] as const);
    const same =
      a.length === b.length &&
      a.every((row, k) => {
        const other = must(b[k], 'variant row');
        return row[0] === other[0] && row[2] === other[2] && Math.abs(row[1] - other[1]) <= 1e-9;
      });
    if (!same) {
      throw new Error(
        `Q4 variant differs from scores.perCase for run ${run.id}, check ${check}: ` +
          `repository ${String(a.length)} rows, first ${JSON.stringify(a[0])}; variant ${String(b.length)} rows, first ${JSON.stringify(b[0])}`,
      );
    }
  }
  return `Q4+scorer_kind returned the same case ids and repeat counts as scores.perCase, with means within 1e-9, on ${String(runs)} (run, check) pairs`;
}

export interface Sizes {
  resultsHeap: number;
  resultsIndexes: number;
  resultsTotal: number;
  attemptIndexBytes: number | null;
}

export async function resultsSizes(ownerUrl: string): Promise<Sizes> {
  const c = new pg.Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    const r = await c.query<{ heap: string; idx: string; total: string; attempt: string | null }>(
      `SELECT pg_relation_size('results')::text AS heap, pg_indexes_size('results')::text AS idx,
              pg_total_relation_size('results')::text AS total,
              pg_relation_size(to_regclass('results_attempt_idx'))::text AS attempt`,
    );
    const row = r.rows[0] as { heap: string; idx: string; total: string; attempt: string | null };
    return {
      resultsHeap: Number(row.heap),
      resultsIndexes: Number(row.idx),
      resultsTotal: Number(row.total),
      attemptIndexBytes: row.attempt === null ? null : Number(row.attempt),
    };
  } finally {
    await c.end();
  }
}

export async function createResultsIndex(ownerUrl: string): Promise<number> {
  const c = new pg.Client({ connectionString: ownerUrl });
  await c.connect();
  const t0 = performance.now();
  try {
    await c.query('CREATE INDEX results_attempt_idx ON results (org_id, attempt_id)');
    await c.query('ANALYZE results');
  } finally {
    await c.end();
  }
  return performance.now() - t0;
}

const SENTINEL = new Error('bench rollback');

async function lsnBytes(
  owner: pg.Client,
  since: string | null,
): Promise<{ lsn: string; bytes: number }> {
  const r = await owner.query<{ lsn: string; bytes: string | null }>(
    since === null
      ? 'SELECT pg_current_wal_insert_lsn()::text AS lsn, NULL AS bytes'
      : 'SELECT pg_current_wal_insert_lsn()::text AS lsn, pg_wal_lsn_diff(pg_current_wal_insert_lsn(), $1::pg_lsn)::text AS bytes',
    since === null ? [] : [since],
  );
  const row = r.rows[0] as { lsn: string; bytes: string | null };
  return { lsn: row.lsn, bytes: Number(row.bytes ?? 0) };
}

export interface InsertCost {
  /** Rows written by each bulk repetition (250,000 when the org has at least 50,000 attempts). */
  bulkRows: number;
  bulkRowsPerSec: Summary;
  bulkWalBytesPerRow: number;
  singleRowMs: Summary;
}

/**
 * Insert cost on `results`, in whatever index state the database is in now: (a) 250,000 rows by INSERT ... SELECT
 * inside BEGIN ... ROLLBACK, repeated, with rows/s and WAL bytes per row; (b) 1,000 single-row results.insert
 * calls through the repository, each rolled back. Rolled-back rows leave dead tuples, so a VACUUM (not ANALYZE)
 * follows, outside the timing.
 */
export async function insertCost(
  urls: Pick<Urls, 'owner'>,
  db: Database,
  appPool: pg.Pool,
  pool: OrgPool,
  reps: number,
  singles: number,
): Promise<InsertCost> {
  const owner = new pg.Client({ connectionString: urls.owner });
  await owner.connect();
  const rates: number[] = [];
  let bulkRows = 0;
  const walPerRow: number[] = [];
  try {
    for (let rep = 0; rep < reps; rep++) {
      await tenantTx(appPool, pool.orgId, async (c) => {
        const before = await lsnBytes(owner, null);
        const t0 = performance.now();
        const res = await c.query(
          `INSERT INTO results (org_id, id, attempt_id, scorer_kind, check_name, status, score, passed, created_at)
           SELECT $1::uuid, ${sqlUuidV7('1790000000000', `'bulk:' || $2::text || ':' || ra.id::text || ':' || ck.ord`)}, ra.id,
                  'check', 'bench_' || ck.ord, 'ok', 0.5, true, now()
           FROM (SELECT id FROM run_attempts WHERE org_id = $1::uuid ORDER BY id LIMIT 50000) ra
           CROSS JOIN generate_series(1, 5) AS ck(ord)`,
          [pool.orgId, String(rep)],
        );
        const ms = performance.now() - t0;
        const after = await lsnBytes(owner, before.lsn);
        const rows = res.rowCount ?? 0;
        const attempts = await c.query<{ n: string }>(
          'SELECT count(*)::text AS n FROM (SELECT 1 FROM run_attempts WHERE org_id = $1::uuid LIMIT 50000) x',
          [pool.orgId],
        );
        const want = Number(attempts.rows[0]?.n) * 5;
        if (rows !== want || rows === 0) {
          throw new Error(`bulk insert wrote ${String(rows)} rows, expected ${String(want)}`);
        }
        bulkRows = rows;
        rates.push((rows / ms) * 1000);
        walPerRow.push(after.bytes / rows);
        throw SENTINEL; // roll back
      }).catch((e: unknown) => {
        if (e !== SENTINEL) throw e;
      });
      await owner.query('VACUUM results');
    }
  } finally {
    await owner.end();
  }
  const singleMs: number[] = [];
  for (let i = 0; i < singles; i++) {
    const attemptId = must(pool.attemptIds[i % pool.attemptIds.length], 'attempt id');
    const t0 = performance.now();
    await db
      .withTenant(pool.orgId, async (r) => {
        await r.results.insert({
          attemptId,
          checkName: `single_${String(i)}`,
          status: 'ok',
          score: 0.5,
          passed: true,
        });
        throw SENTINEL;
      })
      .catch((e: unknown) => {
        if (e !== SENTINEL) throw e;
      });
    singleMs.push(performance.now() - t0);
  }
  await vacuumTable(urls.owner, 'results');
  return {
    bulkRows,
    bulkRowsPerSec: summarize(rates),
    bulkWalBytesPerRow: walPerRow.reduce((a, b) => a + b, 0) / walPerRow.length,
    singleRowMs: summarize(singleMs),
  };
}

async function vacuumTable(ownerUrl: string, table: 'results' | 'run_attempts'): Promise<void> {
  const c = new pg.Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    await c.query(`VACUUM ${table}`);
  } finally {
    await c.end();
  }
}

/**
 * FK path: an owner DELETE of an attempt that no result references. Postgres must check `results` for a referencing
 * row (foreign key, ON DELETE RESTRICT). This is the future purge path that the spec §5 FK-index policy exists for.
 * Each repetition inserts a throwaway attempt and deletes it inside BEGIN ... ROLLBACK; only the DELETE is timed.
 */
export async function fkDeleteCost(
  ownerUrl: string,
  pool: OrgPool,
  reps: number,
): Promise<number[]> {
  const run = pool.bigRuns[0];
  const caseId = pool.caseIds[0];
  if (run === undefined || caseId === undefined) throw new Error('empty parameter pool');
  const c = new pg.Client({ connectionString: ownerUrl });
  await c.connect();
  const out: number[] = [];
  try {
    for (let i = 0; i < reps; i++) {
      await c.query('BEGIN');
      const id = uuidv7From(() => Math.random(), Date.now());
      await c.query(
        `INSERT INTO run_attempts (org_id, id, run_id, case_id, repeat_index, status) VALUES ($1, $2, $3, $4, 9999, 'queued')`,
        [pool.orgId, id, run.id, caseId],
      );
      const t0 = performance.now();
      await c.query('DELETE FROM run_attempts WHERE org_id = $1 AND id = $2', [pool.orgId, id]);
      out.push(performance.now() - t0);
      await c.query('ROLLBACK');
    }
  } finally {
    await c.end();
  }
  return out;
}

// ---- createRun at the planned-attempts cap ------------------------------------------------------------------

export interface CreateRunSample {
  shape: string;
  wallMs: number;
  rssGrowthMb: number;
  heapGrowthMb: number;
  walMb: number;
  probeP95: number;
  probeN: number;
}

const MB = 1024 * 1024;
interface Gc {
  gc?: () => void;
}

/** Issues Q2 back to back on `db` until stopped. The flag lives in an object so the closure sees updates. */
function probeLoop(
  db: Database,
  pool: OrgPool,
  rng: () => number,
): { stop: () => Promise<number[]> } {
  const q2 = byId('Q2');
  const samples: number[] = [];
  const state = { running: true };
  const loop = (async () => {
    while (state.running) {
      const call = q2.make(pool, rng);
      const t0 = performance.now();
      await db.withTenant(call.org, (r) => call.run(r));
      samples.push(performance.now() - t0);
    }
  })();
  return {
    stop: async () => {
      state.running = false;
      await loop;
      return samples;
    },
  };
}

export async function createRunAtCap(
  urls: Pick<Urls, 'app' | 'owner'>,
  large: OrgPool,
  rng: () => number,
  report: Report,
  runsPerShape: number,
): Promise<{ samples: CreateRunSample[]; probeBaseline: Summary; chunks: number }> {
  // Pool of 4 connections: createRun holds one for its whole transaction; the probe uses the others.
  const db = createDatabase(urls.app, { maxConnections: 4 });
  const catalogDb = createDatabase(urls.app, { maxConnections: 2 });
  const owner = new pg.Client({ connectionString: urls.owner });
  await owner.connect();
  try {
    report.line('createRun setup: catalogs for shape A (1,000 cases) and shape B (20,000 cases)');
    const orgA = uuidv7From(rng, Date.UTC(2026, 11, 2));
    const orgB = uuidv7From(rng, Date.UTC(2026, 11, 3));
    const catA = await createCatalog(catalogDb, orgA, 'createrun-a', {
      cases: 1_000,
      revise: false,
    });
    const catB = await createCatalog(catalogDb, orgB, 'createrun-b', {
      cases: 20_000,
      revise: false,
    });
    await vacuumAnalyze(urls.owner);

    // Baseline: the probe alone, same pool, no createRun.
    const baselineProbe = probeLoop(db, large, rng);
    await new Promise((r) => setTimeout(r, 15_000));
    const baseline = await baselineProbe.stop();
    const probeBaseline = summarize(baseline);
    report.line(
      `Q2 probe baseline (no createRun, 4-connection pool): ${fmtSummary(probeBaseline)}`,
    );

    const samples: CreateRunSample[] = [];
    const shapes = [
      { name: 'A: 1,000 cases x 100 repeats', org: orgA, cat: catA, repeats: 100 },
      { name: 'B: 20,000 cases x 5 repeats', org: orgB, cat: catB, repeats: 5 },
    ];
    for (const shape of shapes) {
      for (let i = 0; i < runsPerShape; i++) {
        (globalThis as Gc).gc?.();
        await new Promise((r) => setTimeout(r, 200));
        const base = process.memoryUsage();
        let peakRss = base.rss;
        let peakHeap = base.heapUsed;
        const timer = setInterval(() => {
          const m = process.memoryUsage();
          if (m.rss > peakRss) peakRss = m.rss;
          if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
        }, 5);
        const lsn0 = await lsnBytes(owner, null);
        const probe = probeLoop(db, large, rng);
        const t0 = performance.now();
        const created = await db.withTenant(shape.org, (r) =>
          r.runs.createRun({
            projectId: shape.cat.projectId,
            datasetId: shape.cat.datasetId,
            agentVersionId: must(shape.cat.agentVersionIds[0], 'agent version'),
            mode: 'replay',
            repeats: shape.repeats,
            trigger: 'manual',
            engineVersion: 'bench-engine',
          }),
        );
        const wallMs = performance.now() - t0;
        const during = await probe.stop();
        clearInterval(timer);
        const lsn1 = await lsnBytes(owner, lsn0.lsn);
        if (created.run.plannedAttempts !== 100_000) {
          throw new Error(
            `createRun planned ${String(created.run.plannedAttempts)}, expected 100000`,
          );
        }
        const s: CreateRunSample = {
          shape: shape.name,
          wallMs,
          rssGrowthMb: (peakRss - base.rss) / MB,
          heapGrowthMb: (peakHeap - base.heapUsed) / MB,
          walMb: lsn1.bytes / MB,
          probeP95: during.length === 0 ? Number.NaN : percentile(during, 95),
          probeN: during.length,
        };
        samples.push(s);
        report.line(
          `createRun ${shape.name} #${String(i + 1)}: wall ${(wallMs / 1000).toFixed(2)} s, RSS growth ${s.rssGrowthMb.toFixed(0)} MB, heapUsed growth ${s.heapGrowthMb.toFixed(0)} MB, WAL ${s.walMb.toFixed(0)} MB, concurrent Q2 probe n=${String(s.probeN)} p95=${s.probeP95.toFixed(1)} ms`,
        );
      }
    }
    return { samples, probeBaseline, chunks: Math.ceil(100_000 / attemptChunkRows()) };
  } finally {
    await owner.end();
    await db.close();
    await catalogDb.close();
  }
}
