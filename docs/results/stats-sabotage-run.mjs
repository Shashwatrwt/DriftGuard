// RECORD, not a maintained tool: this is how the S1 sabotage proof was run (log: docs/results/stats-sabotage.txt).
// Runs every sabotage in its own copy outside the repo and writes the raw log to <repo>/docs/results/stats-sabotage.txt.
// Local paths are replaced by <repo> and <scratch> in the log.
//
// usage: node stats-sabotage-run.mjs <repo> <scratch>      (or env SABOTAGE_REPO, SABOTAGE_SCRATCH)
//   <repo>    root of the DriftGuard checkout
//   <scratch> scratch directory outside the repository
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoArg = process.argv[2] ?? process.env.SABOTAGE_REPO;
const scratchArg = process.argv[3] ?? process.env.SABOTAGE_SCRATCH;
if (repoArg === undefined || scratchArg === undefined) {
  throw new Error('usage: node stats-sabotage-run.mjs <repo> <scratch>  (or env SABOTAGE_REPO, SABOTAGE_SCRATCH)');
}
const repo = resolve(repoArg);
const scratch = resolve(scratchArg);
const applyScript = join(dirname(fileURLToPath(import.meta.url)), 'stats-sabotage-apply.mjs');
const work = join(scratch, 'sabotage/work');
const stats = join(repo, 'packages/stats');
const vitest = join(stats, 'node_modules/vitest/vitest.mjs');
const eslint = join(stats, 'node_modules/eslint/bin/eslint.js');
const out = [];
const log = (s = '') => out.push(s);
const redact = (s) => s.split(scratch).join('<scratch>').split(repo).join('<repo>');

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 600000, env: { ...process.env, CI: '1', NO_COLOR: '1' } });
  return { status: r.status, text: `${r.stdout}${r.stderr}` };
}

const cases = [
  ['control', 'unmodified copy (must pass everything)', 'vitest'],
  ['bpr', 'B1 replaced by B-PR (SE = s/sqrt(sum of repeats)); expected: repeat-scaling invariant and smoke fingerprint fail', 'vitest'],
  ['noguard', 'degenerate/non-zero guard removed; expected: the all-zero fixture passes and a test catches it', 'vitest'],
  ['nosort', 'case sort removed from input preparation; expected: the permutation test fails', 'vitest'],
  ['strictz0', 'BCa z0 uses strict "<" instead of mid-ranks for ties; expected: the mirror/tie test fails', 'vitest'],
  ['mathrandom', 'src/_probe.ts calls Math.random(); expected: eslint fails', 'eslint'],
];

log(`DriftGuard S1: sabotage proofs. Date ${new Date().toISOString().slice(0, 10)}. Node ${process.version}.`);
log('Each case is a fresh copy of packages/stats in a scratch directory OUTSIDE the repo (node_modules symlinked), with one');
log('deliberate defect applied by docs/results/stats-sabotage-apply.mjs (exact-one-match string replacement). The repo itself is not modified.');
log('Commands: node <vitest.mjs> run --root <copy> --reporter=default   |   node <eslint.js> <copy>/src (cwd = copy)');
log('');
for (const [name, what, tool] of cases) {
  const a = run('node', [applyScript, name, repo, scratch], scratch);
  log(`================ ${name}: ${what}`);
  log(a.text.trim());
  const copy = join(work, name);
  const r = tool === 'vitest' ? run('node', [vitest, 'run', '--root', copy], copy) : run('node', [eslint, 'src', '--max-warnings', '0'], copy);
  const lines = r.text.split('\n');
  const interesting = lines.filter((l) => /FAIL|✓|×|Test Files|Tests |error|Error|Math\.random|problems?/.test(l) && !/ERR_PNPM|WARN/.test(l));
  log(`exit status: ${String(r.status)}`);
  for (const l of interesting.slice(0, 40)) log(`  ${l.trim()}`);
  log('');
}
const text = redact(`${out.join('\n')}\n`);
writeFileSync(join(repo, 'docs/results/stats-sabotage.txt'), text);
console.log(text);
