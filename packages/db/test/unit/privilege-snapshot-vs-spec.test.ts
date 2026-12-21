import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import snapshot from '../fixtures/privilege-matrix.json' with { type: 'json' };
import m2Snapshot from '../fixtures/privilege-matrix-m2.json' with { type: 'json' };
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

/* ---- M2 spec §3.2: the identity role and the auth_* tables ---- */

const M2_SPEC = fileURLToPath(new URL('../../../../docs/M2_SPEC.md', import.meta.url));
const AUTH_TABLES = ['auth_users', 'auth_sessions', 'auth_accounts', 'auth_verifications'] as const;

interface M2Row {
  tableLevel: string[];
  /** Columns granted UPDATE at column level; UPDATE is then absent from `tableLevel` (migration 0007, probe U8). */
  updateColumns: string[];
  deferred?: string;
  unchanged?: string;
}

/**
 * The privilege KINDS a snapshot row holds: table-level ones, plus UPDATE when it is granted per column.
 * Spec §3.2 names kinds ("SELECT, INSERT, UPDATE") and leaves the exact column lists to M2a (U8), so a
 * column-level UPDATE still satisfies the cell that says UPDATE.
 */
function privilegeKinds(row: M2Row | undefined): string[] {
  if (row === undefined) return [];
  return [
    ...new Set([...row.tableLevel, ...(row.updateColumns.length > 0 ? ['UPDATE'] : [])]),
  ].sort();
}
const m2Auth: Record<string, M2Row> = m2Snapshot.driftguard_auth;
const m2App: Record<string, M2Row> = m2Snapshot.driftguard_app;

interface M2SpecRow {
  /** Raw text of the `driftguard_app` and `driftguard_auth` cells. */
  app: string;
  auth: string;
}

/** Rows of the §3.2 table, keyed by the first-column text with backticks removed. */
function parseM2Matrix(markdown: string): Map<string, M2SpecRow> {
  const start = markdown.indexOf('### 3.2 ');
  const end = markdown.indexOf('### 3.3 ');
  if (start < 0 || end < 0 || end < start) throw new Error('§3.2 not found in M2 spec');
  const rows = new Map<string, M2SpecRow>();
  for (const line of markdown.slice(start, end).split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    const [, first, app, auth] = cells;
    if (first === undefined || app === undefined || auth === undefined) continue;
    rows.set(first.replaceAll('`', ''), { app, auth });
  }
  return rows;
}

/** Table-level privileges named in a cell: backtick spans made only of upper-case privilege words. */
function tableLevelPrivileges(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)]
    .map((m) => m[1] ?? '')
    .filter((span) => /^[A-Z]+(, [A-Z]+)*$/.test(span))
    .flatMap((span) => span.split(', '))
    .sort();
}

describe('privilege snapshot vs. M2 spec §3.2', () => {
  const spec = readFileSync(M2_SPEC, 'utf8');
  const matrix = parseM2Matrix(spec);

  it('the spec matrix has a row for every auth table and for the M1 tables (not vacuous)', () => {
    for (const table of AUTH_TABLES) expect(matrix.has(table), table).toBe(true);
    expect(matrix.has('M1 tables')).toBe(true);
  });

  it('the auth-role snapshot equals the spec, table by table', () => {
    expect(Object.keys(m2Auth).sort()).toEqual([...AUTH_TABLES].sort());
    for (const table of AUTH_TABLES) {
      const row = matrix.get(table);
      expect(row, table).toBeDefined();
      expect(privilegeKinds(m2Auth[table]), table).toEqual(tableLevelPrivileges(row?.auth ?? ''));
    }
  });

  it('column-level UPDATE appears only where table-level UPDATE was revoked (users, sessions), and is never empty-and-table-level at once', () => {
    for (const table of AUTH_TABLES) {
      const row = m2Auth[table];
      if (row === undefined) throw new Error(`no snapshot row for ${table}`);
      if (row.updateColumns.length > 0) {
        expect(row.tableLevel, `${table} has column-level UPDATE`).not.toContain('UPDATE');
      }
    }
    expect(
      Object.keys(m2Auth)
        .filter((t) => (m2Auth[t]?.updateColumns.length ?? 0) > 0)
        .sort(),
    ).toEqual(['auth_sessions', 'auth_users']);
  });

  it('the auth role has no privilege on any M1 tenant table (spec row "M1 tables")', () => {
    expect(matrix.get('M1 tables')?.auth).toBe('none');
  });

  it('the spec gives the app role NO privilege on sessions, accounts and verifications', () => {
    for (const table of ['auth_sessions', 'auth_accounts', 'auth_verifications']) {
      const cell = matrix.get(table)?.app ?? '';
      expect(cell, table).toMatch(/^\*\*none\*\*/);
      expect(tableLevelPrivileges(cell), table).toEqual([]);
      expect(m2App[table]?.tableLevel, table).toEqual([]);
    }
  });

  it('auth_users: the spec grants the app role only a column SELECT, which section 9 defers to M2c', () => {
    const cell = matrix.get('auth_users')?.app ?? '';
    // If the spec cell changes, this fails and the fixture must be reviewed together with the migration.
    expect(cell).toMatch(/^`SELECT \(id, name, email\)`/);
    expect(tableLevelPrivileges(cell)).toEqual([]);
    expect(spec).toContain('the app role gets **no** `auth_*` privilege yet');
    expect(m2App.auth_users).toMatchObject({ tableLevel: [] });
    expect(m2App.auth_users?.deferred).toMatch(/^M2c:/);
  });

  it('the app role holds no table-level UPDATE, DELETE or TRUNCATE on any auth table', () => {
    for (const table of AUTH_TABLES) {
      for (const priv of ['UPDATE', 'DELETE', 'TRUNCATE']) {
        expect(m2App[table]?.tableLevel, `${table} ${priv}`).not.toContain(priv);
      }
    }
  });

  it('the auth role has no TRUNCATE, REFERENCES or TRIGGER on any auth table, and no DELETE on users/accounts', () => {
    for (const table of AUTH_TABLES) {
      for (const priv of ['TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) {
        expect(m2Auth[table]?.tableLevel, `${table} ${priv}`).not.toContain(priv);
      }
    }
    expect(m2Auth.auth_users?.tableLevel).not.toContain('DELETE');
    expect(m2Auth.auth_accounts?.tableLevel).not.toContain('DELETE');
  });
});
