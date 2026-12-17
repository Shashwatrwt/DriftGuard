/**
 * Run provenance for the header of every raw output file (owner's decision 3, 2026-12-17): the git commit, a dirty
 * flag, Node/V8 versions, the worker count and a hash of the cell list. Two additions: `codeSha256`, a hash of the
 * non-test sources that produce results, so that a resumed run can prove it is using the same code even when the
 * working tree is dirty; and `dirtyRelevant`, whether any file under the result-producing directories differs from HEAD.
 * Git is only read (rev-parse, status); nothing is committed or changed.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { sha256Hex } from '@driftguard/core';

const REPO = new URL('../../../', import.meta.url).pathname;
const RESULT_DIRS = ['packages/stats/src', 'packages/stats/sim', 'packages/core/src'];

export interface Provenance {
  commit: string;
  /** Any tracked file modified or any untracked file present, anywhere in the repository. */
  dirty: boolean;
  /** The same, restricted to the directories whose code determines the results. */
  dirtyRelevant: boolean;
  codeSha256: string;
  node: string;
  v8: string;
  platform: string;
  workers: number;
}

function git(args: string[]): string {
  try {
    return execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(path);
  }
  return out;
}

/** SHA-256 over (relative path, content) of every non-test .ts file in the result-producing directories. */
export function codeSha256(): string {
  const parts: string[] = [];
  for (const dir of RESULT_DIRS) {
    for (const file of sources(join(REPO, dir))) {
      parts.push(relative(REPO, file), readFileSync(file, 'utf8'));
    }
  }
  return sha256Hex(parts.join('\u0000'));
}

export function collectProvenance(workers: number): Provenance {
  const commit = git(['rev-parse', 'HEAD']);
  const status = git(['status', '--porcelain']);
  const relevant = git(['status', '--porcelain', '--', ...RESULT_DIRS]);
  return {
    commit: commit === '' ? 'unknown' : commit,
    dirty: status !== '',
    dirtyRelevant: relevant !== '',
    codeSha256: codeSha256(),
    node: process.version,
    v8: process.versions.v8,
    platform: `${process.platform}-${process.arch}`,
    workers,
  };
}
