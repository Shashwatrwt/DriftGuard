// Creates a fresh copy of packages/stats OUTSIDE the repo and applies one sabotage to it.
// usage: node apply.mjs <name>      names: bpr | noguard | nosort | strictz0 | mathrandom
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const repoStats = '/home/shashwat/DriftGuard/packages/stats';
const root = '/tmp/claude-1000/s/477990354564/scratchpad/sabotage/work';
const name = process.argv[2];
const copy = join(root, name);

rmSync(copy, { recursive: true, force: true });
mkdirSync(copy, { recursive: true });
for (const entry of ['src', 'sim', 'package.json', 'tsconfig.json', 'vitest.config.ts', 'eslint.config.mjs']) {
  cpSync(join(repoStats, entry), join(copy, entry), { recursive: true });
}
symlinkSync(join(repoStats, 'node_modules'), join(copy, 'node_modules'));

function patch(file, from, to) {
  const path = join(copy, file);
  const text = readFileSync(path, 'utf8');
  const count = text.split(from).length - 1;
  if (count !== 1) throw new Error(`${file}: expected exactly one occurrence, found ${count}`);
  writeFileSync(path, text.replace(from, () => to));
}

if (name === 'bpr') {
  patch('src/analyze.ts', "import { err, ok } from '@driftguard/core';", "import { err, ok } from '@driftguard/core';\nimport { tQuantile } from './distributions/t.js';");
  patch(
    'src/analyze.ts',
    'fit = pairedT(cases.d, cases.delta, alpha);',
    `fit = pairedT(cases.d, cases.delta, alpha);
    {
      let tr = 0;
      for (let i = 0; i < n; i++) tr += ((cases.baselineRepeats[i] ?? 1) + (cases.candidateRepeats[i] ?? 1)) / 2;
      const se = fit.sd / Math.sqrt(tr);
      const tq = tQuantile(1 - alpha, n - 1);
      fit = { ...fit, lo: fit.estimate - tq * se, hi: fit.estimate + tq * se };
    }`,
  );
} else if (name === 'noguard') {
  patch('src/analyze.ts', '} else if (degenerate || nNonzero < m) {', '} else if (false as boolean) {');
} else if (name === 'nosort') {
  patch('src/input.ts', 'paired.sort((x, y) => compareIds(x.id, y.id));', 'void compareIds;');
} else if (name === 'strictz0') {
  patch('src/methods/bootstrap-bca.ts', 'const proportion = (less + 0.5 * equal) / B;', 'const proportion = less / B + 0 * equal;');
} else if (name === 'mathrandom') {
  writeFileSync(join(copy, 'src/_probe.ts'), 'export const noise = Math.random();\n');
} else if (name === 'control') {
  // no change: the unmodified copy must pass everything the sabotaged copies fail
} else {
  throw new Error(`unknown sabotage ${String(name)}`);
}
console.log(`sabotage '${name}' applied in ${copy}; exists=${String(existsSync(copy))}`);
