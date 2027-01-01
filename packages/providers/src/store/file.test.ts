import { canonicalJson } from '@driftguard/core';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import {
  ORG_A,
  ORG_B,
  describeStoreContract,
  keyOf,
  newRecording,
  sampleResponse,
} from '../../test-support/store-contract.js';
import type { StoreHarness } from '../../test-support/store-contract.js';
import { RecordingIntegrityError } from '../errors.js';
import { createFileRecordingStore, entryPath } from './file.js';
import type { RecordingKey } from './types.js';

interface FileHarness extends StoreHarness {
  root: string;
  files(): Promise<string[]>;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
  );
}

/** Paths of every file under `root`, relative to it, with `/` separators. `[]` if the root does not exist. */
async function listFiles(root: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

const madeDirs: string[] = [];

afterAll(async () => {
  await Promise.all(madeDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A harness over a store root that does NOT exist yet, so "nothing was created" is checkable. */
async function makeHarness(): Promise<FileHarness> {
  const dir = await mkdtemp(join(tmpdir(), 'dg-recordings-'));
  madeDirs.push(dir);
  const root = join(dir, 'store');
  return {
    root,
    store: createFileRecordingStore({ root }),
    files: () => listFiles(root),
    async readRaw(orgId, key) {
      try {
        return await readFile(entryPath(root, orgId, key), 'utf8');
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    async writeRaw(orgId, key, text) {
      const path = entryPath(root, orgId, key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text, 'utf8');
    },
    async dumpAll() {
      const parts: string[] = [];
      for (const file of await listFiles(root)) {
        parts.push(file, await readFile(join(root, file), 'utf8'));
      }
      return parts.join('\n');
    },
    async entryCount() {
      return (await listFiles(root)).filter((file) => file.endsWith('.json')).length;
    },
    async isUntouched() {
      try {
        await stat(root);
        return false;
      } catch (error) {
        if (isNotFound(error)) return true;
        throw error;
      }
    },
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

describeStoreContract('file', makeHarness);

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection, but the call resolved');
    },
    (error: unknown) => error,
  );
}

describe('file store specifics', () => {
  const KEY: RecordingKey = keyOf(newRecording());

  it('F1: a new store instance on the same root reads the entry, byte-equal to what was written', async () => {
    const h = await makeHarness();
    const recording = newRecording({ response: sampleResponse('persisted') });
    const put = await h.store.forOrg(ORG_A).putIfAbsent(recording);
    const fresh = createFileRecordingStore({ root: h.root });
    expect(await fresh.forOrg(ORG_A).get(keyOf(recording))).toEqual(put.entry);
    expect(await h.readRaw(ORG_A, keyOf(recording))).toBe(canonicalJson(put.entry));
  });

  it('F2: every file lives under v1/orgs/<its own org>/recordings/', async () => {
    const h = await makeHarness();
    await h.store.forOrg(ORG_A).putIfAbsent(newRecording({ response: sampleResponse('a') }));
    await h.store.forOrg(ORG_B).putIfAbsent(newRecording({ response: sampleResponse('b') }));
    const files = await h.files();
    expect(files).toHaveLength(2);
    for (const orgId of [ORG_A, ORG_B]) {
      const own = files.filter((file) => file.startsWith(`v1/orgs/${orgId}/recordings/`));
      expect(own).toHaveLength(1);
      const text = await readFile(join(h.root, own[0] ?? ''), 'utf8');
      expect((JSON.parse(text) as { orgId: string }).orgId).toBe(orgId);
    }
    expect(await readdir(h.root)).toEqual(['v1']);
  });

  it("F3: org A's file copied into org B's location is refused when B reads it", async () => {
    const h = await makeHarness();
    await h.store.forOrg(ORG_A).putIfAbsent(newRecording());
    const to = entryPath(h.root, ORG_B, KEY);
    await mkdir(dirname(to), { recursive: true });
    await copyFile(entryPath(h.root, ORG_A, KEY), to);
    const error = await errorOf(h.store.forOrg(ORG_B).get(KEY));
    expect(error).toBeInstanceOf(RecordingIntegrityError);
    expect((error as RecordingIntegrityError).reason).toBe('org_mismatch');
  });

  it('F4: ten concurrent puts of one key store exactly one entry and all see the same value', async () => {
    const h = await makeHarness();
    const org = h.store.forOrg(ORG_A);
    const results = await Promise.all(
      Array.from({ length: 10 }, (_unused, i) =>
        org.putIfAbsent(newRecording({ response: sampleResponse(`writer ${String(i)}`) })),
      ),
    );
    expect(results.filter((result) => result.stored)).toHaveLength(1);
    const winner = results.find((result) => result.stored)?.entry;
    expect(winner).toBeDefined();
    for (const result of results) expect(result.entry).toEqual(winner);
    expect(await org.get(KEY)).toEqual(winner);
    expect(await h.entryCount()).toBe(1);
  });

  it('F5: no temporary file is left behind, after a win, after a loss and after a rejected entry', async () => {
    const h = await makeHarness();
    const org = h.store.forOrg(ORG_A);
    await org.putIfAbsent(newRecording({ response: sampleResponse('first') }));
    await org.putIfAbsent(newRecording({ response: sampleResponse('second') }));
    const rejected = { ...newRecording({ sampleIndex: 1 }), extra: true };
    await errorOf(org.putIfAbsent(rejected));
    expect(await h.files()).toEqual([
      `v1/orgs/${ORG_A}/recordings/rec-1/${KEY.requestHash}/0.json`,
    ]);
  });

  it.each([
    ['an empty file', ''],
    ['a truncated file', '{"format":"driftguard.recording","v":1,'],
  ])('F6: %s is an integrity error, not a miss', async (_label, text) => {
    const h = await makeHarness();
    await h.writeRaw(ORG_A, KEY, text);
    const error = await errorOf(h.store.forOrg(ORG_A).get(KEY));
    expect(error).toBeInstanceOf(RecordingIntegrityError);
    expect((error as RecordingIntegrityError).reason).toBe('unparsable');
  });

  it('F6b: a read error other than "not found" is not turned into a miss', async () => {
    const h = await makeHarness();
    // `v1` is a regular file, so reading below it fails with ENOTDIR, not ENOENT.
    await mkdir(h.root, { recursive: true });
    await writeFile(join(h.root, 'v1'), 'not a directory', 'utf8');
    const error = await errorOf(h.store.forOrg(ORG_A).get(KEY));
    expect(error).toBeInstanceOf(Error);
    expect((error as { code?: unknown }).code).toBe('ENOTDIR');
  });

  describe('F7: entryPath is a second layer that holds even if the validators are loosened', () => {
    const ROOT = join(tmpdir(), 'dg-f7-root');
    const valid = { recordingId: 'rec-1', requestHash: `v1-${'a'.repeat(64)}`, sampleIndex: 0 };

    it('returns a path under <root>/v1/orgs/<orgId>/recordings/ for valid components', () => {
      expect(entryPath(ROOT, ORG_A, valid)).toBe(
        join(ROOT, 'v1', 'orgs', ORG_A, 'recordings', 'rec-1', valid.requestHash, '0.json'),
      );
    });

    it.each<[string, string, Partial<RecordingKey>]>([
      ['orgId ..', '..', {}],
      ['recordingId ..', ORG_A, { recordingId: '..' }],
      ['recordingId ../x', ORG_A, { recordingId: '../x' }],
      ['an absolute recordingId', ORG_A, { recordingId: '/etc/passwd' }],
      ['requestHash ../../escape', ORG_A, { requestHash: '../../escape' }],
      ['a NUL byte in recordingId', ORG_A, { recordingId: 'rec\u0000-1' }],
    ])('throws for %s, with a message that names no component', (_label, orgId, patch) => {
      const thrown = ((): unknown => {
        try {
          return entryPath(ROOT, orgId, { ...valid, ...patch });
        } catch (error) {
          return error;
        }
      })();
      expect(thrown).toBeInstanceOf(RangeError);
      expect((thrown as RangeError).message).toBe('recording path escapes its directory');
    });
  });
});
