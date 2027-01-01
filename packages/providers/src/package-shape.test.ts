import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

// Requirement (plan section 1, docs/adr/0020): providers -> core only, no external runtime dependency beyond zod,
// and pino only as a test dependency. The literals below are the requirement, not derived from the code.
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  exports: Record<string, unknown>;
};

describe('package shape', () => {
  it('has exactly two runtime dependencies: core and zod', () => {
    expect(Object.keys(manifest.dependencies).sort()).toEqual(['@driftguard/core', 'zod']);
  });

  it('never depends at runtime on db, auth, stats, an ORM, a driver or an AI SDK', () => {
    const forbidden = [
      '@driftguard/db',
      '@driftguard/auth',
      '@driftguard/stats',
      'pg',
      'ai',
      'pino',
    ];
    for (const name of forbidden) {
      expect(manifest.dependencies).not.toHaveProperty(name);
    }
  });

  it('uses pino only as a dev dependency, at the exact pin apps/api uses', () => {
    expect(manifest.devDependencies.pino).toBe('10.4.0');
  });

  it('exposes exactly the root entry and the testing subpath', () => {
    expect(Object.keys(manifest.exports).sort()).toEqual(['.', './testing']);
  });
});
