import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import * as committed from '@driftguard/db/auth-schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  applyReviewedDeviations,
  cascadeProblems,
  diffShapes,
  shapeOf,
} from '../support/schema-shape.js';
import type { SchemaShape } from '../support/schema-shape.js';

const run = promisify(execFile);

const PACKAGE_DIR = fileURLToPath(new URL('../../', import.meta.url));
const OPTIONS_TS = join(PACKAGE_DIR, 'src', 'options.ts');
const CLI = join(PACKAGE_DIR, 'node_modules', 'auth', 'dist', 'index.mjs');
const SCRATCH_ROOT = join(PACKAGE_DIR, '.drift-tmp'); // gitignored; inside the package so imports resolve

/**
 * Schema drift (M2 spec §3.1 amendment, §9 M2a-2): the committed Drizzle schema must equal `auth generate`
 * output generated from the SHIPPING options (`buildAuthOptions`), except the reviewed deviation list. A
 * Better Auth upgrade that adds a column, or an edit of our options that changes the model, fails here.
 *
 * The CLI loads `.env` from its working directory, so it is run from an empty temp directory, with a minimal
 * environment (no inherited secrets), telemetry off, and no database connection (placeholder URL, lazy pool).
 */
let generated: SchemaShape;
let generatedSource: string;
let workDir: string;

beforeAll(async () => {
  expect(existsSync(CLI), `auth CLI not installed at ${CLI}`).toBe(true);
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  workDir = mkdtempSync(join(SCRATCH_ROOT, 'gen-'));
  const config = join(workDir, 'auth.config.ts');
  const output = join(workDir, 'auth-schema.ts');
  writeFileSync(
    config,
    [
      `import { betterAuth } from 'better-auth';`,
      `import { drizzle } from 'drizzle-orm/node-postgres';`,
      `import { buildAuthOptions } from ${JSON.stringify(OPTIONS_TS)};`,
      `const db = drizzle('postgres://placeholder:placeholder@127.0.0.1:1/placeholder');`,
      `export const auth = betterAuth(`,
      `  buildAuthOptions(`,
      `    {`,
      `      databaseUrl: 'postgres://placeholder:placeholder@127.0.0.1:1/placeholder',`,
      `      secret: 'placeholder-secret-for-schema-generation-only-0000',`,
      `      baseURL: 'http://localhost:3000',`,
      `      trustedOrigins: ['http://localhost:3000'],`,
      `      production: false,`,
      `      sendVerificationEmail: () => undefined,`,
      `    },`,
      `    db as never,`,
      `  ),`,
      `);`,
      ``,
    ].join('\n'),
  );

  await run(
    process.execPath,
    [CLI, 'generate', '--cwd', workDir, '--config', config, '--output', output, '--yes'],
    {
      cwd: workDir,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: workDir,
        BETTER_AUTH_TELEMETRY: '0',
        CI: '1',
        NODE_ENV: 'development',
      },
      timeout: 100_000,
    },
  );

  generatedSource = readFileSync(output, 'utf8');
  const mod = (await import(pathToFileURL(output).href)) as Record<string, unknown>;
  generated = shapeOf(mod);
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe('committed auth schema vs `auth generate` from the shipping options', () => {
  it('the generator produced the four tables (not vacuous)', () => {
    expect(Object.keys(generated).sort()).toEqual([
      'auth_accounts',
      'auth_sessions',
      'auth_users',
      'auth_verifications',
    ]);
    expect(generatedSource).toContain('auth_users');
  });

  it('equals the committed schema except the reviewed deviations (uuid ids, timestamptz)', () => {
    const problems = diffShapes(applyReviewedDeviations(generated), shapeOf(committed));
    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('the generator still emits the ids as text and the dates without a zone (the deviations are real)', () => {
    // If the generator started emitting uuid / timestamptz itself, the deviation list is stale and must be pruned.
    const users = generated.auth_users;
    expect(users?.columns.id?.sqlType).toBe('text');
    expect(users?.columns.created_at?.sqlType).toBe('timestamp');
    expect(generated.auth_sessions?.columns.user_id?.sqlType).toBe('text');
  });

  it('CASCADE: the generator emits it for the two user_id keys, and only those two cascade in the committed schema', () => {
    const generatedCascades = Object.values(generated)
      .flatMap((t) => t.foreignKeys)
      .filter((fk) => fk.onDelete === 'cascade')
      .map((fk) => fk.name)
      .sort();
    expect(generatedCascades).toEqual([
      'auth_accounts_user_id_auth_users_id_fk',
      'auth_sessions_user_id_auth_users_id_fk',
    ]);
    expect(cascadeProblems(shapeOf(committed))).toEqual([]);
  });
});
