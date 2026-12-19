// Per-cell comparison of the sample output against the stored Stage 1 lines (same match rule as run.ts verifyAgainst).
import { readFileSync } from 'node:fs';

const [, , sample, reference] = process.argv;
const idOf = (line) => /^\{.*?"id":"([^"]+)"/.exec(line)?.[1];
const ref = new Map();
for (const line of readFileSync(reference, 'utf8').split('\n')) {
  const id = idOf(line);
  if (id !== undefined) ref.set(id, line);
}
const rows = [];
for (const line of readFileSync(sample, 'utf8').split('\n').slice(1)) {
  if (line.length === 0) continue;
  const id = idOf(line);
  const stored = ref.get(id);
  rows.push({ id, group: id.split(':')[0], same: stored === line, stored: stored !== undefined });
}
rows.sort((a, b) => a.id.localeCompare(b.id));
for (const r of rows)
  console.log(`${r.same ? 'IDENTICAL' : 'DIFFERENT'}  ${r.stored ? '' : '(not in reference!) '}${r.id}`);
const by = {};
for (const r of rows) {
  by[r.group] ??= { identical: 0, different: 0 };
  by[r.group][r.same ? 'identical' : 'different']++;
}
console.log(JSON.stringify(by));
