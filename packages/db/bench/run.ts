import { execFileSync } from 'node:child_process';
import { cpus, release, totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import { runAudit } from '../src/audit/audit.js';
import { createDatabase } from '../src/index.js';
import type { Database } from '../src/index.js';
import { readSettings, startBenchContainer } from './container.js';
import type { BenchContainer } from './container.js';
import { assertPlan, explainQuery, explainStatement } from './explain.js';
import type { Finding, QueryPlanReport } from './explain.js';
import {
  Q4_SCORER_KIND_SQL,
  assertVariantEquivalent,
  createResultsIndex,
  createRunAtCap,
  fkDeleteCost,
  insertCost,
  q4ScorerKindItem,
  repoItem,
  resultsSizes,
  sampleItems,
} from './experiments.js';
import type { Item } from './experiments.js';
import { makeRng } from './ids.js';
import { must } from './must.js';
import { sampleConcurrent, sampleQueries } from './measure.js';
import type { OrgChoice, SampleSet } from './measure.js';
import { BUDGETS_MS, QUERIES, RESULTS_INDEX_SENSITIVE, loadPool } from './queries.js';
import type { QueryDef, QueryId } from './queries.js';
import { Report } from './report.js';
import { seed } from './seed.js';
import type { SeedResult } from './seed.js';
import { fmtMs, fmtSummary, percentile, summarize } from './stats.js';
import { TIERS, expectedCounts } from './tiers.js';
import type { TierName } from './tiers.js';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/, '');

interface Args {
  tier: TierName;
  seedName: string;
  samples: number;
  warmup: number;
  diagSamples: number;
  phases: Set<string>;
  out: string | undefined;
  expectResultsIndex: boolean;
  allowL: boolean;
  shmMb: number | undefined;
}

const ALL_PHASES = ['warm', 'explain', 'conc', 'cold', 'index', 'createrun', 'noindex'];

function parseArgs(argv: string[]): Args {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i === -1 ? undefined : argv[i + 1];
  };
  const has = (name: string): boolean => argv.includes(`--${name}`);
  const tier = (get('tier') ?? 'S').toUpperCase() as TierName;
  if (!(tier in TIERS)) throw new Error(`--tier must be one of ${Object.keys(TIERS).join(', ')}`);
  // `index` is the historical decision phase: it needs a database WITHOUT results_attempt_idx, which no
  // migrated database is since 0004 (ADR 0013). It is therefore not a default.
  const defaultPhases = ALL_PHASES.filter((p) => p !== 'index');
  const phases = (get('phases') ?? defaultPhases.join(',')).split(',').map((s) => s.trim());
  for (const p of phases) if (!ALL_PHASES.includes(p)) throw new Error(`unknown phase ${p}`);
  const num = (name: string, dflt: number): number => {
    const v = get(name);
    return v === undefined ? dflt : Number(v);
  };
  return {
    tier,
    seedName: get('seed') ?? 'bench-1',
    samples: num('samples', 500),
    warmup: num('warmup', 50),
    diagSamples: num('diag-samples', 100),
    phases: new Set(phases),
    out: get('out'),
    // Migration 0004 creates results_attempt_idx, so it is expected unless --no-results-index is given.
    expectResultsIndex: !has('no-results-index'),
    allowL: has('allow-l'),
    shmMb: get('shm-mb') === undefined ? undefined : Number(get('shm-mb')),
  };
}

const sh = (cmd: string, args: string[]): string => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 20_000 }).trim();
  } catch {
    return '(unavailable)';
  }
};

function describeEnvironment(r: Report, args: Args, container: BenchContainer): void {
  r.section('ENVIRONMENT');
  const cpu = cpus();
  r.line(`date (UTC): ${new Date().toISOString()}`);
  r.line(`cpu: ${cpu[0]?.model ?? '?'} x ${String(cpu.length)} logical cores (as seen by WSL2)`);
  r.line(`ram (WSL2): ${(totalmem() / 1024 ** 3).toFixed(1)} GiB`);
  r.line(`kernel: ${release()}`);
  r.line(
    `node: ${process.version}   pnpm: ${(process.env.npm_config_user_agent ?? '?').split(' ')[0] ?? '?'}`,
  );
  r.line(
    `docker: ${sh('docker', ['info', '--format', '{{.ServerVersion}} on {{.OperatingSystem}}, {{.NCPU}} CPUs, {{.MemTotal}} bytes'])}`,
  );
  r.line(
    `container limits (ShmSize bytes / Memory bytes / NanoCpus; 0 = unlimited): ${sh('docker', ['inspect', '--format', '{{.HostConfig.ShmSize}} / {{.HostConfig.Memory}} / {{.HostConfig.NanoCpus}}', container.containerId()])}`,
  );
  r.line(
    `image: ${sh('docker', ['inspect', '--format', '{{.Image}}', container.containerId()])} (postgres:17-alpine)`,
  );
  r.line(
    'power state / other load: NOT detectable from WSL2; recorded as told by the user (see the checkpoint note)',
  );
  r.line(
    `bench: tier ${args.tier}, seed "${args.seedName}", samples ${String(args.samples)}, warm-up ${String(args.warmup)}, diagnostic samples ${String(args.diagSamples)}, expect results index: ${String(args.expectResultsIndex)}`,
  );
}

function table(r: Report, title: string, set: SampleSet, defs: readonly QueryDef[]): void {
  r.line(title);
  for (const d of defs) {
    const s = set.get(d.id);
    if (s === undefined || s.length === 0) continue;
    const sum = summarize(s);
    const budget = BUDGETS_MS[d.id];
    r.line(
      `  ${d.id.padEnd(4)} ${fmtSummary(sum)}${budget === undefined ? '' : `   [budget p95 <= ${String(budget)} ms]`}   (${d.label})`,
    );
  }
}

function verdicts(r: Report, set: SampleSet, minSamples: number): void {
  r.line('Budget verdicts (large org, warm, p95 of client-observed wall time):');
  for (const [id, budget] of Object.entries(BUDGETS_MS) as [QueryId, number][]) {
    const s = set.get(id);
    if (s === undefined) continue;
    const p95 = percentile(s, 95);
    const basis =
      s.length >= minSamples
        ? ''
        : `  (DIAGNOSTIC ONLY: n=${String(s.length)} < ${String(minSamples)})`;
    r.line(
      `  ${id.padEnd(4)} p95 ${fmtMs(p95)} ms vs budget ${String(budget)} ms: ${p95 <= budget ? 'PASS' : 'MISS'}${basis}`,
    );
  }
}

async function loadAllPools(
  urls: { owner: string },
  seeded: SeedResult,
  tier: (typeof TIERS)[TierName],
  seedName: string,
): Promise<OrgChoice> {
  const rng = makeRng(0xfeed ^ seedName.length);
  const rngInt = (n: number): number => Math.floor(rng() * n);
  const large = await loadPool(urls.owner, seeded.large.orgId, rngInt, tier.large.checks);
  const small = [];
  for (const id of seeded.smallOrgIds)
    small.push(await loadPool(urls.owner, id, rngInt, tier.small.checks));
  return { kind: 'large', large, small };
}

async function explainPhase(
  r: Report,
  urls: { app: string },
  choice: OrgChoice,
  expectResultsIndex: boolean,
  rng: () => number,
  only?: readonly QueryId[],
): Promise<Finding[]> {
  r.section(
    `EXPLAIN (ANALYZE, BUFFERS, SETTINGS)  [expect results_attempt_idx: ${String(expectResultsIndex)}]`,
  );
  const findings: Finding[] = [];
  const named = new Set<number>();
  for (const def of QUERIES) {
    if (only !== undefined && !only.includes(def.id)) continue;
    for (const [label, pool] of [
      ['LARGE ORG', choice.large],
      ['SMALL ORG', must(choice.small[0], 'small org pool')],
    ] as const) {
      const call = def.make(pool, rng);
      const rep: QueryPlanReport = await explainQuery(urls.app, def, call);
      named.add(rep.namedStatements);
      r.line();
      r.line(`--- ${def.id} ${def.label} :: ${label} ---`);
      r.line(rep.text);
      if (label === 'LARGE ORG') {
        const f = assertPlan(def.id, rep.plans, def.plan(expectResultsIndex));
        findings.push(...f);
        r.line(
          f.length === 0
            ? `plan assertions ${def.id}: OK`
            : f
                .map(
                  (x) =>
                    `plan ${x.fatal ? 'ASSERTION FAILED' : 'finding'} [${x.kind}]: ${x.message}`,
                )
                .join('\n'),
        );
        if (def.id === 'Q1' && f.some((x) => x.fatal)) {
          // Diagnostic only (no assertion): is an index plan available, and what does the planner think it costs?
          const alt = await explainQuery(urls.app, def, call, ['enable_seqscan = off']);
          r.line();
          r.line(
            '--- Q1 DIAGNOSTIC (same statement and parameters, SET LOCAL enable_seqscan = off; not a fix, not asserted) ---',
          );
          r.line(alt.text);
        }
      }
    }
  }
  r.line();
  r.line(
    `named prepared statements seen after a call (0 = every call is planned with its actual parameters, so no generic plan can occur): ${[...named].join(', ')}`,
  );
  return findings;
}

const budgeted = QUERIES.filter((q) => BUDGETS_MS[q.id] !== undefined);

async function indexDecision(
  r: Report,
  urls: { app: string; owner: string },
  choice: OrgChoice,
  diag: number,
  rng: () => number,
): Promise<{ fatal: Finding[] }> {
  r.section(
    'INDEX DECISION: results (org_id, attempt_id)   [diagnostic passes use few samples; verdicts come from a later >= 500-sample run]',
  );
  const db = createDatabase(urls.app, { maxConnections: 1 });
  const appPool = new pg.Pool({ connectionString: urls.app, max: 2 });
  const affected = QUERIES.filter((q) => RESULTS_INDEX_SENSITIVE.includes(q.id));
  const fatal: Finding[] = [];
  try {
    const small = choice.small;
    const smallItem = (def: QueryDef): Item => ({
      key: `${def.id}@small`,
      make: (g) => {
        const call = def.make(must(small[Math.floor(g() * small.length)], 'small org pool'), g);
        return () => db.withTenant(call.org, (rr) => call.run(rr));
      },
    });
    const items = (withVariant: boolean): Item[] => [
      ...affected.map((d) => repoItem(db, d, choice.large)),
      ...affected.map(smallItem),
      ...(withVariant ? [q4ScorerKindItem(appPool, choice.large)] : []),
    ];
    r.line(await assertVariantEquivalent(db, appPool, choice.large));

    // (a) + (c): no index. Interleaved in one container.
    const sizes0 = await resultsSizes(urls.owner);
    r.line(
      `before: results heap ${String(sizes0.resultsHeap)} B, all indexes ${String(sizes0.resultsIndexes)} B, total ${String(sizes0.resultsTotal)} B`,
    );
    const noIdx = await sampleItems(items(true), diag, 10, rng);
    const ins0 = await insertCost(urls, db, appPool, choice.large, 5, 1000);
    const fk0 = await fkDeleteCost(urls.owner, choice.large, 5);

    // plan of variant (c)
    const run = choice.large.bigRuns[0];
    if (run === undefined) throw new Error('no big run');
    const exC = await explainStatement(urls.app, choice.large.orgId, {
      sql: Q4_SCORER_KIND_SQL,
      params: [choice.large.orgId, run.id, choice.large.checks[0]],
    });
    r.line();
    r.line('--- Q4 + scorer_kind = check (variant c), no new index ---');
    r.line(exC.text);

    // (b): create the index.
    const buildMs = await createResultsIndex(urls.owner);
    const sizes1 = await resultsSizes(urls.owner);
    r.line();
    r.line(
      `CREATE INDEX results_attempt_idx ON results (org_id, attempt_id) + ANALYZE: ${(buildMs / 1000).toFixed(1)} s`,
    );
    r.line(
      `after:  results heap ${String(sizes1.resultsHeap)} B, all indexes ${String(sizes1.resultsIndexes)} B, total ${String(sizes1.resultsTotal)} B; results_attempt_idx alone ${String(sizes1.attemptIndexBytes)} B`,
    );
    const withIdx = await sampleItems(items(false), diag, 10, rng);
    const ins1 = await insertCost(urls, db, appPool, choice.large, 5, 1000);
    const fk1 = await fkDeleteCost(urls.owner, choice.large, 5);
    const withPlans = await explainPhase(
      r,
      urls,
      choice,
      true,
      rng,
      affected.map((q) => q.id),
    );
    fatal.push(...withPlans.filter((f) => f.fatal));

    r.line();
    r.line(`Timings (ms), ${String(diag)} samples each, interleaved within a state:`);
    for (const [key, a] of noIdx) {
      const b = withIdx.get(key);
      r.line(
        `  ${key.padEnd(15)} no index: ${fmtSummary(summarize(a))}` +
          (b === undefined ? '' : `\n  ${''.padEnd(15)} with idx: ${fmtSummary(summarize(b))}`),
      );
    }
    r.line();
    r.line(
      'Insert cost on results (250,000-row INSERT ... SELECT in BEGIN/ROLLBACK x5; single-row repository insert x1,000, each rolled back):',
    );
    for (const [name, ins] of [
      ['no index', ins0],
      ['with index', ins1],
    ] as const) {
      r.line(
        `  ${name.padEnd(10)} bulk (${String(ins.bulkRows)} rows/rep) rows/s ${fmtSummary(ins.bulkRowsPerSec).replace(/ ms$/, '')}; WAL ${ins.bulkWalBytesPerRow.toFixed(1)} B/row; single-row ${fmtSummary(ins.singleRowMs)}`,
      );
    }
    r.line(
      `FK path (owner DELETE of an unreferenced attempt, 5 reps): no index ${fk0.map(fmtMs).join(', ')} ms; with index ${fk1.map(fmtMs).join(', ')} ms`,
    );

    r.line();
    r.line(
      'Rule evaluation (DIAGNOSTIC, n=' +
        String(diag) +
        '): "add the index if it fixes any budget miss"',
    );
    let fixes = false;
    for (const id of ['Q4', 'Q4t', 'Q5'] as const) {
      const a = noIdx.get(id);
      const b = withIdx.get(id);
      if (a === undefined || b === undefined) continue;
      const budget = must(BUDGETS_MS[id], 'budget');
      const pa = percentile(a, 95);
      const pb = percentile(b, 95);
      const missWithout = pa > budget;
      const passWith = pb <= budget;
      const near = Math.abs(pa - budget) / budget < 0.2;
      if (missWithout && passWith) fixes = true;
      r.line(
        `  ${id}: p95 without ${fmtMs(pa)} ms (${missWithout ? 'MISS' : 'pass'}), with ${fmtMs(pb)} ms (${passWith ? 'pass' : 'MISS'})${near ? '  WITHIN 20% OF BUDGET: extend to 500 samples before applying the rule' : ''}`,
      );
    }
    r.line(
      fixes
        ? '  => reason A applies in this diagnostic: the index fixes at least one budget miss.'
        : '  => reason A does not apply in this diagnostic; decide on the spec 5 FK-index policy (reason B) and report the write cost above.',
    );
  } finally {
    await db.close();
    await appPool.end();
  }
  return { fatal };
}

/**
 * Final phase of the with-index run: drop results_attempt_idx and re-time the three budgeted
 * results-heavy queries at full sample count (large org), so the "misses without the index"
 * claim does not rest on the 100-sample diagnostic. Runs last: nothing measured after it.
 */
async function noIndexPass(
  r: Report,
  urls: { app: string; owner: string },
  choice: OrgChoice,
  samples: number,
  warmup: number,
  rng: () => number,
): Promise<void> {
  r.section(
    `NO-INDEX PASS: results_attempt_idx dropped as the last step, ${String(samples)} samples after ${String(warmup)} warm-up rounds, large org, warm`,
  );
  r.line(
    'Purpose: replace the n=100 no-index diagnostic with a full-size sample. This database is discarded afterwards; budget verdicts above come from the WITH-index state.',
  );
  const owner = new pg.Client({ connectionString: urls.owner });
  await owner.connect();
  try {
    await owner.query('DROP INDEX results_attempt_idx');
    await owner.query('ANALYZE results');
  } finally {
    await owner.end();
  }
  const db = createDatabase(urls.app, { maxConnections: 1 });
  try {
    const items = QUERIES.filter((q) => ['Q4', 'Q4t', 'Q5'].includes(q.id)).map((d) =>
      repoItem(db, d, choice.large),
    );
    const res = await sampleItems(items, samples, warmup, rng);
    for (const [key, xs] of res) {
      const budget = key === 'Q4' || key === 'Q4t' || key === 'Q5' ? BUDGETS_MS[key] : undefined;
      const p95 = percentile(xs, 95);
      r.line(
        `  ${key.padEnd(4)} no index: ${fmtSummary(summarize(xs))}${budget === undefined ? '' : `   [budget p95 <= ${String(budget)} ms: ${p95 <= budget ? 'PASS' : 'MISS'}]`}`,
      );
    }
  } finally {
    await db.close();
  }
}

function capVerdict(r: Report, res: Awaited<ReturnType<typeof createRunAtCap>>): void {
  r.section('createRun at 100,000 planned attempts: cap rule');
  r.line(`INSERT chunks per run (derived from limits.ts, not measured): ${String(res.chunks)}`);
  r.line(
    'Memory caveat: RSS and heapUsed are sampled every 5 ms from the same event loop; a busy loop can delay a sample, so peaks are lower bounds.',
  );
  for (const shape of [...new Set(res.samples.map((s) => s.shape))]) {
    const xs = res.samples.filter((s) => s.shape === shape);
    const wall = Math.max(...xs.map((s) => s.wallMs));
    const rss = Math.max(...xs.map((s) => s.rssGrowthMb));
    const probe = Math.max(...xs.map((s) => s.probeP95));
    r.line(
      `  ${shape} (${String(xs.length)} runs): worst wall ${(wall / 1000).toFixed(2)} s [< 10 s: ${wall < 10_000 ? 'PASS' : 'FAIL'}]; worst RSS growth ${rss.toFixed(0)} MB [< 500 MB: ${rss < 500 ? 'PASS' : 'FAIL'}]; worst concurrent Q2 probe p95 ${probe.toFixed(1)} ms vs baseline ${fmtMs(res.probeBaseline.p95)} ms [<= 50 ms: ${probe <= 50 ? 'PASS' : 'FAIL'}]`,
    );
  }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.tier === 'L' && !args.allowL) {
    process.stderr.write(
      'Tier L (50M results) is supported by the generator but is never run here; pass --allow-l to override.\n',
    );
    return 1;
  }
  const tier = TIERS[args.tier];
  const report = new Report(REPO_ROOT);
  const rng = makeRng(0xbe4c4 ^ args.seedName.length);
  let container: BenchContainer | undefined;
  let exit = 0;
  const fatal: Finding[] = [];
  try {
    report.line(`M1b-2b benchmark, tier ${args.tier}`);
    container = await startBenchContainer(
      args.shmMb === undefined ? {} : { shmBytes: args.shmMb * 1024 * 1024 },
    );
    const bc = container;
    describeEnvironment(report, args, bc);
    report.section('POSTGRES SETTINGS (SHOW, as the owner; image defaults, no flags changed)');
    for (const [k, v] of Object.entries(await readSettings(bc.urls().owner)))
      report.line(`  ${k}: ${v}`);

    report.section('SEED');
    const exp = expectedCounts(tier);
    report.line(
      `expected (tier formula): attempts ${String(exp.totalAttempts)}, results ${String(exp.totalResults)}; large org project runs ${String(exp.largeProjectRuns)}`,
    );
    const seeded = await seed(bc.urls(), tier, args.seedName);
    for (const p of seeded.phases) report.line(`  ${p.name}: ${(p.ms / 1000).toFixed(1)} s`);
    report.line(`fingerprint: ${JSON.stringify(seeded.fingerprint)}`);
    const violations = await runAudit(bc.urls().owner);
    report.line(`db:audit after seeding: ${String(violations.length)} violation(s)`);
    if (violations.length > 0) {
      for (const v of violations.slice(0, 20))
        report.line(`  ${v.rule} ${v.table} ${v.id} ${v.detail ?? ''}`);
      throw new Error('seeded data is not audit-clean: aborting before any measurement');
    }
    const choice = await loadAllPools(bc.urls(), seeded, tier, args.seedName);
    report.line(
      `large org project: ${String(choice.large.runListLength)} runs (${String(choice.large.bigRuns.length)} completed big runs, ${String(choice.large.suites.length)} suites)`,
    );
    const fresh = (): Database => createDatabase(bc.urls().app, { maxConnections: 1 });

    if (args.phases.has('warm')) {
      report.section(
        `WARM: ${String(args.samples)} samples after ${String(args.warmup)} warm-up rounds, concurrency 1`,
      );
      const db = fresh();
      try {
        const large = await sampleQueries(
          db,
          QUERIES,
          { ...choice, kind: 'large' },
          args.samples,
          args.warmup,
          rng,
        );
        table(report, 'LARGE ORG (warm):', large, QUERIES);
        verdicts(report, large, 500);
        const small = await sampleQueries(
          db,
          QUERIES,
          { ...choice, kind: 'small' },
          args.samples,
          args.warmup,
          rng,
        );
        table(report, 'SMALL ORG, a random one of 20 per sample (warm, reported):', small, QUERIES);
      } finally {
        await db.close();
      }
    }
    if (args.phases.has('explain')) {
      fatal.push(
        ...(await explainPhase(report, bc.urls(), choice, args.expectResultsIndex, rng)).filter(
          (f) => f.fatal,
        ),
      );
    }
    if (args.phases.has('conc')) {
      report.section(
        'CONCURRENCY 4 (reported, not budgeted): 4 workers, pool of 4, large org, warm',
      );
      const db = createDatabase(bc.urls().app, { maxConnections: 4 });
      try {
        for (const def of budgeted) {
          await sampleConcurrent(db, def, { ...choice, kind: 'large' }, args.warmup, 4, rng);
          const s = await sampleConcurrent(
            db,
            def,
            { ...choice, kind: 'large' },
            args.samples,
            4,
            rng,
          );
          report.line(`  ${def.id.padEnd(4)} ${fmtSummary(summarize(s))}`);
        }
      } finally {
        await db.close();
      }
    }
    if (args.phases.has('cold')) {
      report.section(
        'COLD: container restarted before EACH series, no warm-up (reported, not budgeted)',
      );
      report.line(
        'A restart empties shared_buffers, the plan and catalog caches; the Docker VM page cache survives, so this is a lower bound on true cold latency.',
      );
      for (const def of budgeted) {
        for (const kind of ['large', 'small'] as const) {
          await bc.restart();
          const db = fresh();
          try {
            const set = await sampleQueries(db, [def], { ...choice, kind }, args.samples, 0, rng);
            const s = must(set.get(def.id), 'cold samples');
            report.line(
              `  ${def.id.padEnd(4)} ${kind.padEnd(5)} first sample ${fmtMs(must(s[0], 'first sample'))} ms; ${fmtSummary(summarize(s))}`,
            );
          } finally {
            await db.close();
          }
        }
      }
    }
    if (args.phases.has('index')) {
      if (args.expectResultsIndex)
        throw new Error(
          'the index phase needs a database without results_attempt_idx; pass --no-results-index (only possible on a database migrated before 0004)',
        );
      fatal.push(...(await indexDecision(report, bc.urls(), choice, args.diagSamples, rng)).fatal);
    }
    if (args.phases.has('createrun')) {
      report.section('CREATERUN AT 100,000 PLANNED ATTEMPTS');
      capVerdict(report, await createRunAtCap(bc.urls(), choice.large, rng, report, 5));
    }
    if (args.phases.has('noindex')) {
      if (!args.expectResultsIndex)
        throw new Error(
          'the noindex phase drops results_attempt_idx; it needs migration 0004 applied (do not pass --no-results-index)',
        );
      await noIndexPass(report, bc.urls(), choice, args.samples, args.warmup, rng);
    }

    report.section('FINAL AUDIT');
    const finalViolations = await runAudit(bc.urls().owner);
    report.line(`db:audit at the end: ${String(finalViolations.length)} violation(s)`);
    if (finalViolations.length > 0) exit = 2;
    if (fatal.length > 0) {
      report.section('PLAN ASSERTION FAILURES');
      for (const f of fatal) report.line(`  [${f.kind}] ${f.message}`);
      exit = 2;
    }
    report.line();
    report.line(`exit code: ${String(exit)}`);
  } catch (error) {
    report.line();
    report.line(
      `BENCH ERROR: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
    exit = 1;
  } finally {
    if (container !== undefined) await container.stop();
    report.line('container and its volumes removed');
    if (args.out !== undefined) report.write(args.out);
  }
  return exit;
}

process.exitCode = await main();
