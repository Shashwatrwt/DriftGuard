import {
  appBoundary,
  authBoundary,
  dbBoundary,
  sqlGuard,
} from '@driftguard/eslint-config/boundaries';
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

const BETTER_AUTH_IMPORTS = [
  "import { betterAuth } from 'better-auth';",
  "import { toNodeHandler } from 'better-auth/node';",
  "import { drizzleAdapter } from 'better-auth/adapters/drizzle';",
  "import { createAuthEndpoint } from '@better-auth/core/api';",
  "export { betterAuth } from 'better-auth';",
  "const m = await import('better-auth');",
  "const m = await import('@better-auth/core');",
  "const b = require('better-auth/node');",
  "import auth from 'auth';",
];

describe('Better Auth is importable by packages/auth only (M2 spec §9, M2a-2)', () => {
  it.each(BETTER_AUTH_IMPORTS)('apps and other packages reject: %s', (code) => {
    expect(app(code).length).toBeGreaterThan(0);
  });

  it.each(BETTER_AUTH_IMPORTS)('packages/db rejects: %s', (code) => {
    expect(lint(code, 'packages/db/src/x.js', dbBoundary).length).toBeGreaterThan(0);
  });

  it.each(BETTER_AUTH_IMPORTS)('packages/auth allows: %s', (code) => {
    expect(lint(code, 'packages/auth/src/x.js', authBoundary)).toEqual([]);
  });

  it('does not reject the workspace package @driftguard/auth, nor look-alike names', () => {
    expect(app("import { createAuth } from '@driftguard/auth';")).toEqual([]);
    expect(app("import x from 'authority';")).toEqual([]);
    expect(app("import x from 'better-authish';")).toEqual([]);
  });
});

describe('db boundary: the database layer may use the driver and ORM', () => {
  it.each([
    "import pg from 'pg';",
    "import { sql } from 'drizzle-orm';",
    "import { pgTable } from 'drizzle-orm/pg-core';",
  ])('allows: %s', (code) => {
    expect(lint(code, 'packages/db/src/x.js', dbBoundary)).toEqual([]);
  });
});

describe('auth boundary: packages/auth owns the identity pool, and nothing else of the database layer', () => {
  const auth = (code: string): string[] => lint(code, 'packages/auth/src/x.js', authBoundary);

  it.each([
    "import pg from 'pg';",
    "import { Pool } from 'pg';",
    "import { drizzle } from 'drizzle-orm/node-postgres';",
    "import { pgTable } from 'drizzle-orm/pg-core';",
    "import * as schema from '@driftguard/db/auth-schema';",
    "const m = await import('@driftguard/db/auth-schema');",
    "import { createDatabase } from '@driftguard/db';",
  ])('allows: %s', (code) => {
    expect(auth(code)).toEqual([]);
  });

  it.each([
    "import { runs } from '@driftguard/db/schema';",
    "import { runs } from '@driftguard/db/src/schema/index.js';",
    "import { runs } from '@driftguard/db/dist/schema/index.js';",
    "import x from '@driftguard/db/auth-schema-extra';",
    "export { x } from '@driftguard/db/dist/auth-schema.js';",
    "const m = await import('@driftguard/db/schema');",
    "const m = require('@driftguard/db/src/index.js');",
    "import Pool from 'pg-pool';",
  ])('rejects: %s', (code) => {
    expect(auth(code).length).toBeGreaterThan(0);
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
