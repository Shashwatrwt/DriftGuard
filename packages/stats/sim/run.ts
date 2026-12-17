/**
 * CLI: node --import tsx sim/run.ts --tier smoke|timing [--out file] [--workers N] [--log file] [--verify-against f]
 *      node --import tsx sim/run.ts --tier full --stage 1|2 --out file [--workers N] [--log file]
 *           [--dry-run] [--stop-after K] [--force-resume] [--stride K --offset O --verify-against f]
 *
 * The full tier is only reachable through the two declared stages (docs/results/stats-run-plan.md). A stage writes
 * `<out>.partial` as cells finish and is resumable: run the same command again and finished cells are not redone. The
 * header of the output file carries provenance (commit, dirty flag, Node/V8, worker count, cell-list hash); the
 * determinism digest (`cellsSha256`) covers the cell lines only, so it is the same for any worker count.
 */
import { readFileSync, writeFileSync } from 'node:fs';

import { canonicalJson } from '@driftguard/core';

import { collectProvenance } from './provenance.js';
import { projectRuntime } from './projection.js';
import { cellListSha256, headerLine, runGrid } from './runner.js';
import { fullGrid, simulationsFor, smokeGrid, stageGrid, timingGrid } from './scenarios.js';
import type { CellSpec } from './scenarios.js';
import { runStage, StoppedEarly } from './store.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
}
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

const logLines: string[] = [];
function say(line: string): void {
  logLines.push(line);
  process.stdout.write(`${line}\n`);
}
const mcse = (p: number, S: number): number => Math.sqrt((p * (1 - p)) / S);

/** Cell counts, replicate counts and the restated MCSE of every (n, S) combination of a stage. */
function describePlan(
  name: string,
  cells: readonly CellSpec[],
  reference: readonly CellSpec[],
): void {
  const preregistered = new Map(reference.map((c) => [c.id, c.S]));
  const total = cells.reduce((a, c) => a + c.S, 0);
  say(
    `${name}: ${String(cells.length)} cells, ${String(total)} replicates, cell-list sha256 ${cellListSha256(cells)}`,
  );
  const groups = new Map<string, { cells: number; changed: number }>();
  const combos = new Map<string, { n: number; S: number; count: number; changed: number }>();
  for (const c of cells) {
    const changed = preregistered.get(c.id) !== c.S;
    const g = groups.get(c.group) ?? { cells: 0, changed: 0 };
    g.cells++;
    g.changed += changed ? 1 : 0;
    groups.set(c.group, g);
    const key = `${String(c.n)}|${String(c.S)}`;
    const k = combos.get(key) ?? { n: c.n, S: c.S, count: 0, changed: 0 };
    k.count++;
    k.changed += changed ? 1 : 0;
    combos.set(key, k);
  }
  for (const [g, v] of groups)
    say(
      `  group ${g}: ${String(v.cells)} cells, ${String(v.changed)} with S different from the pre-registered S`,
    );
  say('  n      S      cells  changed  MCSE@0.05  MCSE@0.10  MCSE@0.50  (0.075 − 0.05)/MCSE@0.05');
  for (const k of [...combos.values()].sort((a, b) => a.n - b.n || a.S - b.S)) {
    say(
      `  ${String(k.n).padEnd(6)} ${String(k.S).padEnd(6)} ${String(k.count).padEnd(6)} ${String(k.changed).padEnd(8)} ` +
        `${mcse(0.05, k.S).toFixed(4)}     ${mcse(0.1, k.S).toFixed(4)}     ${mcse(0.5, k.S).toFixed(4)}     ${(0.025 / mcse(0.05, k.S)).toFixed(1)}`,
    );
  }
}

function verifyAgainst(reference: string, cellLines: readonly string[]): void {
  const byId = new Map<string, string>();
  for (const line of readFileSync(reference, 'utf8').split('\n')) {
    const m = /^\{.*?"id":"([^"]+)"/.exec(line);
    if (m?.[1] !== undefined) byId.set(m[1], line);
  }
  let same = 0;
  let different = 0;
  for (const line of cellLines) {
    const id = /^\{.*?"id":"([^"]+)"/.exec(line)?.[1];
    if (id !== undefined && byId.get(id) === line) same++;
    else different++;
  }
  say(`verify-against: ${String(same)} identical, ${String(different)} different`);
  if (different > 0) process.exitCode = 1;
}

async function main(): Promise<void> {
  const tier = arg('tier') ?? 'smoke';
  const workers = Number(arg('workers') ?? 1);
  const stride = Number(arg('stride') ?? 1);
  const offset = Number(arg('offset') ?? 0);
  const out = arg('out');
  const verify = arg('verify-against');
  const started = performance.now();

  if (tier === 'full') {
    const stageArg = arg('stage');
    if (flag('dry-run') && stageArg === undefined) {
      describePlan('Stage 1 (n <= 300, pre-registered S)', stageGrid(1), fullGrid());
      say('');
      describePlan(
        'Stage 2 (n > 300; fallback S at n = 1000/5000, power-curve cap; G7 at its pre-registered S)',
        stageGrid(2),
        fullGrid(),
      );
      const log = arg('log');
      if (log !== undefined) writeFileSync(log, `${logLines.join('\n')}\n`);
      return;
    }
    if (stageArg !== '1' && stageArg !== '2')
      throw new Error('tier full needs --stage 1 or --stage 2');
    const stage = stageArg === '1' ? 1 : 2;
    let cells = stageGrid(stage);
    if (stride > 1) cells = cells.filter((_, i) => i % stride === offset);
    if (flag('dry-run')) {
      describePlan(`Stage ${stageArg}`, cells, fullGrid());
      return;
    }
    if (out === undefined) throw new Error('tier full needs --out');
    const provenance = collectProvenance(workers);
    say(`provenance: ${canonicalJson(provenance)}`);
    if (provenance.dirtyRelevant)
      say(
        'WARNING: result-producing directories differ from HEAD; this run is not reproducible from the commit.',
      );
    try {
      const result = await runStage(cells, {
        out,
        tier,
        stage,
        workers,
        provenance,
        ...(arg('stop-after') === undefined ? {} : { stopAfter: Number(arg('stop-after')) }),
        ...(flag('force-resume') ? { force: true } : {}),
        progress: (done, total, id, ms) => {
          process.stderr.write(
            `[${String(done)}/${String(total)}] ${id} ${(ms / 1000).toFixed(1)}s\n`,
          );
        },
      });
      say(
        `stage=${stageArg} cells=${String(result.cells)} resumed=${String(result.resumedCells)} computed=${String(result.computedCells)} workers=${String(workers)}`,
      );
      say(`cellsSha256=${result.cellsSha256}`);
      say(
        `seeds checked=${String(result.seedsChecked)} collisions=${String(result.seedCollisions)}`,
      );
      say(`wall seconds this session=${((performance.now() - started) / 1000).toFixed(1)}`);
      if (verify !== undefined)
        verifyAgainst(
          verify,
          readFileSync(out, 'utf8')
            .split('\n')
            .slice(1)
            .filter((l) => l.length > 0),
        );
      if (result.seedCollisions > 0) process.exitCode = 1;
    } catch (error) {
      if (error instanceof StoppedEarly) {
        say(error.message);
        process.exitCode = 3;
      } else throw error;
    }
    const log = arg('log');
    if (log !== undefined) writeFileSync(log, `${logLines.join('\n')}\n`);
    return;
  }

  let cells: CellSpec[];
  if (tier === 'smoke') cells = smokeGrid();
  else if (tier === 'timing') cells = timingGrid();
  else throw new Error(`unknown tier ${tier}`);
  if (stride > 1) cells = cells.filter((_, i) => i % stride === offset);
  const run = await runGrid(tier, cells, workers, (done, total, id, ms) => {
    process.stderr.write(`[${String(done)}/${String(total)}] ${id} ${(ms / 1000).toFixed(1)}s\n`);
  });
  const seconds = (performance.now() - started) / 1000;
  if (out !== undefined) {
    const header = headerLine(tier, cells, {
      stage: null,
      cellListSha256: cellListSha256(cells),
      cellsSha256: run.sha256,
      sessions: [collectProvenance(workers)],
    });
    writeFileSync(out, `${[header, ...run.cellLines].join('\n')}\n`);
  }
  if (verify !== undefined) verifyAgainst(verify, run.cellLines);
  say(`tier=${tier} cells=${String(cells.length)} workers=${String(workers)}`);
  say(`cellsSha256=${run.sha256}`);
  say(`seeds checked=${String(run.seedsChecked)} collisions=${String(run.seedCollisions)}`);
  say(`wall seconds=${seconds.toFixed(1)}`);
  if (tier === 'timing') {
    run.results.forEach((r, i) => {
      say(`timing ${r.id} S=${String(r.S)} ${((run.msPerCell[i] ?? 0) / 1000).toFixed(2)}s`);
    });
    const timings = cells.map((spec, i) => ({ spec, ms: run.msPerCell[i] ?? 0 }));
    const variants: [string, CellSpec[]][] = [
      ['all cells at the pre-registered S', fullGrid()],
      ['Stage 1 (n <= 300, pre-registered S)', stageGrid(1)],
      ['Stage 2 (n > 300, fallback S + power-curve cap)', stageGrid(2)],
    ];
    let totalCpu = 0;
    for (const [label, grid] of variants) {
      const p = projectRuntime(timings, grid, 4, false);
      if (label.startsWith('Stage')) totalCpu += p.cpuSeconds;
      const parts = Object.entries(p.byGroup)
        .map(([g, s]) => `${g} ${(s / 3600).toFixed(2)}h`)
        .join(', ');
      say(
        `projection, ${label}, 4 workers: ${p.wallHours.toFixed(2)} h wall = ${(p.cpuSeconds / 3600).toFixed(1)} CPU-hours / 4; CPU-hours per group: ${parts}`,
      );
    }
    say(`projection, Stage 1 + Stage 2, 4 workers: ${(totalCpu / 4 / 3600).toFixed(2)} h wall`);
    say(
      `(pre-registered S for n = 1000 is ${String(simulationsFor(1000))} and for n = 5000 ${String(simulationsFor(5000))})`,
    );
  }
  const log = arg('log');
  if (log !== undefined) writeFileSync(log, `${logLines.join('\n')}\n`);
  if (run.seedCollisions > 0) process.exitCode = 1;
}

await main();
