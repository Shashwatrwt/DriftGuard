import { fileURLToPath } from 'node:url';

import { ESLint, Linter } from 'eslint';
import type { Linter as LinterNs } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * N12 (T12, T13, spec §4.1, §8): lint keeps raw route mounting and `withTenant` out of `apps/api/src`. The check runs
 * against the REAL resolved configuration of each file class (`ESLint#calculateConfigForFile`), not against a copy of
 * the selectors: that is what exposes the flat-config trap where a later `no-restricted-syntax` block REPLACES the
 * base boundary selectors (dynamic `import('pg')`, `require`, Better Auth) instead of adding to them.
 * Limit: lint is syntactic. `const a = app; a.get(...)` and `this.app.get(...)` are not seen here; N10 catches them.
 */

const cwd = fileURLToPath(new URL('../../', import.meta.url));
const eslint = new ESLint({ cwd });
const linter = new Linter();

const RULES = ['no-restricted-syntax', 'no-restricted-imports'] as const;
type Rules = Record<string, LinterNs.RuleEntry>;
const resolved = new Map<string, Rules>();

async function rulesFor(file: string): Promise<Rules> {
  const cached = resolved.get(file);
  if (cached !== undefined) return cached;
  const config = (await eslint.calculateConfigForFile(file)) as
    { rules?: Record<string, LinterNs.RuleEntry | undefined> } | undefined;
  if (config === undefined) throw new Error(`ESLint resolved no configuration for ${file}`);
  const rules: Rules = {};
  for (const name of RULES) {
    const entry = config.rules?.[name];
    if (entry !== undefined) rules[name] = entry;
  }
  resolved.set(file, rules);
  return rules;
}

async function messages(file: string, code: string): Promise<LinterNs.LintMessage[]> {
  const rules = await rulesFor(file);
  return linter.verify(
    code,
    [
      {
        files: ['**/*.js'],
        languageOptions: { sourceType: 'module', ecmaVersion: 'latest' },
        rules,
      },
    ],
    { filename: 'snippet.js' },
  );
}

const SRC = 'src/routes/example.ts';
const EXEMPT = ['src/app.ts', 'src/http/define-route.ts'] as const;
const TEST = 'test/unit/example.ts';

beforeAll(async () => {
  // Resolving a config for a missing file is fine, but make sure the real files resolve too.
  for (const file of [SRC, TEST, ...EXEMPT]) await rulesFor(file);
});

describe('N12: forbidden in apps/api/src (every snippet must produce an N12 message)', () => {
  it.each([
    ["app.get('/x', h);", 'raw route mount'],
    ["app.post('/x', h);", 'raw route mount'],
    ["app.put('/x', h);", 'raw route mount'],
    ["app.patch('/x', h);", 'raw route mount'],
    ["app.delete('/x', h);", 'raw route mount'],
    ["app.all('/x', h);", 'raw route mount'],
    ["app.use('/x', h);", 'raw layer mount'],
    ["router.get('/x', h);", 'raw route mount'],
    ["server.options('/x', h);", 'raw route mount'],
    ["api.head('/x', h);", 'raw route mount'],
    ["app.route('/x');", 'raw route mount'],
    ["import express from 'express'; const r = express.Router();", 'Router'],
    ["import { Router } from 'express';", 'Router'],
    ['const r = Router();', 'Router'],
    ["db.withTenant('x', fn);", 'withTenant call'],
    ["db['withTenant']('x', fn);", 'withTenant computed access'],
    ['const { withTenant } = db;', 'withTenant destructuring'],
    ["import { withTenant } from '@driftguard/db';", 'withTenant import'],
  ])('%s  (%s)', async (code) => {
    const found = await messages(SRC, code);
    expect(
      found.some((m) => m.ruleId === 'no-restricted-syntax' && m.message.includes('N12')),
    ).toBe(true);
  });

  it('the base boundary selectors still apply (the override trap): dynamic import and require of the driver or Better Auth', async () => {
    for (const code of [
      "await import('pg');",
      "await import('drizzle-orm');",
      "const x = require('pg');",
      "await import('better-auth');",
    ]) {
      const found = await messages(SRC, code);
      expect(
        found.some(
          (m) =>
            m.ruleId === 'no-restricted-syntax' &&
            /Apps reach the database only through|Better Auth/.test(m.message),
        ),
        code,
      ).toBe(true);
    }
  });

  it('the base import restrictions still apply (static import of pg)', async () => {
    const found = await messages(SRC, "import pg from 'pg';");
    expect(found.some((m) => m.ruleId === 'no-restricted-imports')).toBe(true);
  });
});

describe('N12: allowed everywhere (no false positives on ordinary code)', () => {
  it.each([SRC, ...EXEMPT, TEST])('%s', async (file) => {
    for (const code of [
      "const v = map.get('k');",
      "const h = headers.get('x');",
      'await db.withMember(input, fn);',
      'await db.createOrgWithOwner(user, input);',
      'app.listen(4000);',
      "app.set('trust proxy', 1);",
      "app.disable('x-powered-by');",
      'res.status(200).json({});',
    ]) {
      expect(await messages(file, code), `${file}: ${code}`).toEqual([]);
    }
  });
});

describe('N12: the two files that mount may mount, but never reach withTenant', () => {
  it.each(EXEMPT)('%s: mounting is allowed', async (file) => {
    for (const code of [
      "app.get('/x', h);",
      "app.all('/x', h);",
      'app.use(h);',
      "app.post('/x', h);",
    ]) {
      expect(await messages(file, code), `${file}: ${code}`).toEqual([]);
    }
  });

  it.each(EXEMPT)('%s: withTenant and the driver stay forbidden', async (file) => {
    for (const code of [
      "db.withTenant('x', fn);",
      "import { withTenant } from '@driftguard/db';",
      "await import('pg');",
    ]) {
      expect((await messages(file, code)).length, `${file}: ${code}`).toBeGreaterThan(0);
    }
  });
});

describe('N12: tests keep the raw seam', () => {
  it('test files may mount raw routes (mountRoutes tests do)', async () => {
    expect(await messages(TEST, "app.get('/boom', h);")).toEqual([]);
  });
});
