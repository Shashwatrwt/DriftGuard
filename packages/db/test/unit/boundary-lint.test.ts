import { appBoundary, sqlGuard } from '@driftguard/eslint-config/boundaries';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

/**
 * Proves the two ESLint rules the spec calls for actually bite (spec §6, §14): apps cannot reach the
 * database driver, the ORM or the schema, and source cannot issue session-level SQL state.
 * Lint runs on JS snippets with the rule fragments only (no type information needed).
 */
const linter = new Linter();
const lint = (code: string, filename: string, config: Linter.Config): string[] =>
  linter
    .verify(code, [{ files: ['**/*.js'], ...config }], { filename })
    .map((m) => `${m.ruleId ?? 'parse-error'}: ${m.message}`);

const app = (code: string): string[] => lint(code, 'apps/api/src/route.js', appBoundary);

describe('app boundary: apps may import repositories only', () => {
  it.each([
    "import { Pool } from 'pg';",
    "import pg from 'pg';",
    "import { drizzle } from 'drizzle-orm';",
    "import { drizzle } from 'drizzle-orm/node-postgres';",
    "import { pgTable } from 'drizzle-orm/pg-core';",
    "import { runs } from '@driftguard/db/src/schema/index.js';",
    "import { runs } from '@driftguard/db/dist/schema/index.js';",
    "import { runs } from '@driftguard/db/schema';",
    // The auth schema subpath is for packages/auth only (M2 spec §3.1); apps and everything else are refused.
    "import { auth_users } from '@driftguard/db/auth-schema';",
    "export { auth_sessions } from '@driftguard/db/auth-schema';",
    "const m = await import('@driftguard/db/auth-schema');",
    "export { Pool } from 'pg';",
    "const m = await import('pg');",
    "const pg = require('pg');",
    "const d = require('drizzle-orm/node-postgres');",
  ])('rejects: %s', (code) => {
    expect(app(code).length).toBeGreaterThan(0);
  });

  it.each([
    "import { createDatabase } from '@driftguard/db';",
    "import { canonicalJson } from '@driftguard/core';",
    "import { readFile } from 'node:fs/promises';",
    "import express from 'express';",
  ])('allows: %s', (code) => {
    expect(app(code)).toEqual([]);
  });
});

describe('SQL guard: no session-level state in source', () => {
  const src = (code: string, allowSetConfig = false): string[] =>
    lint(code, 'src/repo/x.js', sqlGuard({ allowSetConfig }));

  it.each([
    "const q = sql`SET app.org_id = 'x'`;",
    "const q = 'SET SESSION app.org_id = 1';",
    "const q = 'set session app.org_id = 1';",
    "const q = 'SET ROLE postgres';",
    "const q = 'RESET ROLE';",
    "const q = 'SET SESSION AUTHORIZATION postgres';",
    "const q = 'SET search_path = public';",
    "const q = sql`SELECT set_config('app.org_id', 'x', false)`;",
    "const q = sql`SELECT set_config('app.org_id', ${id},false)`;",
  ])('rejects: %s', (code) => {
    expect(src(code, true).length).toBeGreaterThan(0);
  });

  it('rejects any set_config( outside the one allowed file', () => {
    expect(
      src("const q = sql`SELECT set_config('app.org_id', ${id}, true)`;", false).length,
    ).toBeGreaterThan(0);
  });

  it('allows the tenant-setting form in the allowed file, and ordinary SQL anywhere', () => {
    expect(src("const q = sql`SELECT set_config('app.org_id', ${id}, true)`;", true)).toEqual([]);
    expect(src("const q = 'UPDATE users SET role = 1';")).toEqual([]);
    expect(src("const q = 'UPDATE t SET name = $1 WHERE id = $2';")).toEqual([]);
    expect(src("const q = 'SET LOCAL app.org_id = $1';")).toEqual([]);
    expect(src("const q = 'INSERT INTO t VALUES (1) ON CONFLICT DO UPDATE SET x = 1';")).toEqual(
      [],
    );
  });
});
