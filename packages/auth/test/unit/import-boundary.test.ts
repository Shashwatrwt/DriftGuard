import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * "Only packages/auth may import better-auth and @driftguard/db/auth-schema" (M2 spec §9, M2a-2) as a check on
 * the files themselves, independent of ESLint configuration (a config block that replaces a rule, or a file
 * ESLint does not lint, cannot hide an import from this test). Imports are read with TypeScript's own
 * scanner, so a specifier inside a string literal or comment is not mistaken for one.
 */
const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.turbo', '.next', '.drift-tmp']);
const SOURCE = /\.(?:[cm]?[jt]sx?)$/;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : walk(join(dir, entry.name));
    return SOURCE.test(entry.name) ? [join(dir, entry.name)] : [];
  });
}

const workspaceFiles = ['packages', 'apps'].flatMap((root) => walk(join(REPO, root)));
const inAuthPackage = (file: string): boolean =>
  relative(REPO, file).split(sep).slice(0, 2).join('/') === 'packages/auth';

function specifiers(file: string): string[] {
  return ts
    .preProcessFile(readFileSync(file, 'utf8'), true, true)
    .importedFiles.map((i) => i.fileName);
}

const isBetterAuth = (s: string): boolean =>
  s === 'better-auth' ||
  s.startsWith('better-auth/') ||
  s.startsWith('@better-auth/') ||
  s === 'auth';
const isAuthSchema = (s: string): boolean => s === '@driftguard/db/auth-schema';

describe('import boundary, checked on the files', () => {
  it('scans a non-trivial number of workspace files (not vacuous)', () => {
    expect(workspaceFiles.length).toBeGreaterThan(50);
  });

  it('positive control: the scanner sees packages/auth importing better-auth and the auth schema', () => {
    const auth = workspaceFiles.filter(inAuthPackage).flatMap(specifiers);
    expect(auth.some(isBetterAuth)).toBe(true);
    expect(auth.some(isAuthSchema)).toBe(true);
  });

  it('no file outside packages/auth imports better-auth, @better-auth/*, or the auth CLI package', () => {
    const offenders = workspaceFiles
      .filter((f) => !inAuthPackage(f))
      .filter((f) => specifiers(f).some(isBetterAuth))
      .map((f) => relative(REPO, f));
    expect(offenders).toEqual([]);
  });

  it('no file outside packages/auth imports @driftguard/db/auth-schema', () => {
    const offenders = workspaceFiles
      .filter((f) => !inAuthPackage(f))
      .filter((f) => specifiers(f).some(isAuthSchema))
      .map((f) => relative(REPO, f));
    expect(offenders).toEqual([]);
  });

  it('no manifest outside packages/auth declares better-auth, @better-auth/* or auth', () => {
    const manifests = ['packages', 'apps'].flatMap((root) =>
      readdirSync(join(REPO, root), { withFileTypes: true })
        .filter((e) => e.isDirectory() && !(root === 'packages' && e.name === 'auth'))
        .map((e) => join(REPO, root, e.name, 'package.json'))
        .filter((p) => {
          try {
            readFileSync(p);
            return true;
          } catch {
            return false; // directories with no manifest yet (apps/web, apps/worker placeholders)
          }
        }),
    );
    expect(manifests.length).toBeGreaterThan(3);
    const offenders = manifests.filter((p) => {
      const pkg = JSON.parse(readFileSync(p, 'utf8')) as Record<
        string,
        Record<string, string> | undefined
      >;
      const names = [
        'dependencies',
        'devDependencies',
        'peerDependencies',
        'optionalDependencies',
      ].flatMap((key) => Object.keys(pkg[key] ?? {}));
      return names.some(isBetterAuth);
    });
    expect(offenders.map((p) => relative(REPO, p))).toEqual([]);
  });
});
