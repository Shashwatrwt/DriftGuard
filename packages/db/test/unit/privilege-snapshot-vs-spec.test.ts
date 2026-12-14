import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import snapshot from '../fixtures/privilege-matrix.json' with { type: 'json' };
import { TABLES } from '../harness/tables.js';

const SPEC = fileURLToPath(new URL('../../../../docs/M1_SPEC.md', import.meta.url));

interface Row {
  tableLevel: string[];
  updateColumns: string[];
}

/** Splits on commas that are not inside parentheses. */
function topLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else current += ch;
  }
  if (current.trim() !== '') parts.push(current.trim());
  return parts;
}

function parseSpecMatrix(markdown: string): Map<string, Row> {
  const start = markdown.indexOf('**Privilege matrix (app role)**');
  const end = markdown.indexOf('**Creating an org without a tenant yet:**');
  if (start < 0 || end < 0) throw new Error('privilege matrix section not found in spec');
  const rows = new Map<string, Row>();
  for (const line of markdown.slice(start, end).split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    const first = cells[1];
    const second = cells[2];
    if (first === undefined || second === undefined) continue;
    const names = [...first.matchAll(/`([a-z_]+)`/g)].map((m) => m[1] ?? '');
    if (names.length === 0 || !names.every((n) => (TABLES as readonly string[]).includes(n)))
      continue;
    const row: Row = { tableLevel: [], updateColumns: [] };
    for (const priv of topLevelCommas(second.replaceAll('`', ''))) {
      const column = /^UPDATE\s*\((.+)\)$/.exec(priv);
      if (column?.[1] !== undefined) {
        row.updateColumns = column[1]
          .split(',')
          .map((c) => c.trim())
          .sort();
      } else row.tableLevel.push(priv);
    }
    row.tableLevel.sort();
    for (const name of names) rows.set(name, row);
  }
  return rows;
}

describe('privilege snapshot vs. spec §6', () => {
  const fromSpec = parseSpecMatrix(readFileSync(SPEC, 'utf8'));

  it('the spec matrix covers exactly the nine tables', () => {
    expect([...fromSpec.keys()].sort()).toEqual([...TABLES].sort());
  });

  it('the committed snapshot equals the spec matrix, table by table', () => {
    for (const table of TABLES) {
      expect(snapshot[table], table).toEqual(fromSpec.get(table));
    }
  });

  it('no table-level UPDATE appears anywhere (r4: column-level only)', () => {
    for (const table of TABLES) expect(snapshot[table].tableLevel).not.toContain('UPDATE');
  });
});
