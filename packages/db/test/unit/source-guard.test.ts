import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * P6a (spec §8.4): no module under src/ may issue a session-level SET or set_config(..., false).
 * Session-level state survives on a pooled connection and leaks the tenant to the next borrower.
 */
export function findSessionLevelStatements(rawSource: string): string[] {
  // Comments may name the forbidden patterns (to warn against them); only code counts.
  const source = rawSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const hits: string[] = [];
  // `SET x`, `SET SESSION x` (but not `SET LOCAL`), for the settings that could carry tenant or role context.
  for (const m of source.matchAll(
    /\bSET\s+(?:SESSION\s+)?(?:app\.\w+|ROLE\b|SESSION AUTHORIZATION\b|search_path\b|row_security\b)/gi,
  )) {
    hits.push(m[0]);
  }
  // Every set_config( call must have a literal `true` as its third argument.
  for (const m of source.matchAll(/set_config\s*\(([^)]*)\)/gi)) {
    const args = (m[1] ?? '').split(',').map((a) => a.trim());
    if (args[2] !== 'true') hits.push(m[0]);
  }
  return hits;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sourceFiles(join(dir, e.name))
      : e.name.endsWith('.ts')
        ? [join(dir, e.name)]
        : [],
  );
}

describe('P6a source guard', () => {
  it('detects the patterns it guards against (self-test)', () => {
    expect(findSessionLevelStatements("SET app.org_id = 'x'")).toHaveLength(1);
    expect(findSessionLevelStatements("set session app.org_id = 'x'")).toHaveLength(1);
    expect(findSessionLevelStatements("SELECT set_config('app.org_id', $1, false)")).toHaveLength(
      1,
    );
    expect(findSessionLevelStatements("SELECT set_config('app.org_id', $1)")).toHaveLength(1);
    expect(findSessionLevelStatements('SET ROLE postgres')).toHaveLength(1);
  });

  it('ignores comments that merely mention the patterns (self-test)', () => {
    expect(
      findSessionLevelStatements('// never SET app.org_id or set_config(a, b, false)'),
    ).toEqual([]);
    expect(
      findSessionLevelStatements('/** set_config(a, b, false) is forbidden */ const x = 1;'),
    ).toEqual([]);
  });

  it('accepts the allowed forms (self-test)', () => {
    expect(findSessionLevelStatements("SELECT set_config('app.org_id', ${orgId}, true)")).toEqual(
      [],
    );
    expect(findSessionLevelStatements("SET LOCAL app.org_id = 'x'")).toEqual([]);
    expect(findSessionLevelStatements('UPDATE t SET name = 1')).toEqual([]);
  });

  it('finds no session-level SET or set_config(..., false) in src/', () => {
    const root = fileURLToPath(new URL('../../src', import.meta.url));
    const offenders = sourceFiles(root)
      .map((file) => ({ file, hits: findSessionLevelStatements(readFileSync(file, 'utf8')) }))
      .filter((r) => r.hits.length > 0);
    expect(offenders).toEqual([]);
  });
});
