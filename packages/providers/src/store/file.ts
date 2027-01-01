import { sha256Hex } from '@driftguard/core';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

import { buildEntry, parseEntry, serializeEntry, verifyEntry } from './entry.js';
import { assertOrgId, assertRecordingKey } from './keys.js';
import type { OrgRecordingStore, RecordedEntry, RecordingKey, RecordingStore } from './types.js';

export interface FileStoreOptions {
  /** Directory that holds the store. Created on the first write, never by `forOrg` or a rejected call. */
  root: string;
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === code;
}

/**
 * Path of one entry: `<root>/v1/orgs/<orgId>/recordings/<recordingId>/<requestHash>/<sampleIndex>.json`.
 * Exported for tests only (it is not in the package index).
 *
 * This is a SECOND layer. The shared validators already reject every component that could leave the directory,
 * before any I/O. This function does not trust them: it asserts that the resolved path lies under
 * `<root>/v1/orgs/<orgId>/recordings/`, which is stricter than "under root" (`recordings/../x` is still under
 * root). The message names no component: a component can be attacker-chosen.
 */
export function entryPath(root: string, orgId: string, key: RecordingKey): string {
  const base = resolve(root);
  // Built by concatenation, NOT `join`: `join` would normalise a `..` in orgId away and the check would pass.
  const prefix = `${base}${sep}v1${sep}orgs${sep}${orgId}${sep}recordings${sep}`;
  const escapes = (): RangeError => new RangeError('recording path escapes its directory');
  if ([orgId, key.recordingId, key.requestHash].some((part) => part.includes('\u0000'))) {
    throw escapes();
  }
  const path = resolve(
    base,
    'v1',
    'orgs',
    orgId,
    'recordings',
    key.recordingId,
    key.requestHash,
    `${String(key.sampleIndex)}.json`,
  );
  if (!path.startsWith(prefix)) throw escapes();
  return path;
}

/** `null` only for "no such file". Any other read error (permissions, a file where a directory should be) surfaces. */
async function readEntry(path: string): Promise<RecordedEntry | null> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return null;
    throw error;
  }
  return parseEntry(text);
}

// Temp names are unique within the process by a counter and differ between entries by a content hash. No clock
// and no random source: shipped code stays deterministic (docs/adr/0020).
let tempCounter = 0;

/**
 * Atomic put-if-absent: write a temp file in the entry's own directory, then `link()` it to the final name.
 * `link` fails with EEXIST if the name is taken, so of several concurrent writers exactly one wins, and a reader
 * never sees a partially written entry (the final name appears complete or not at all). Returns whether THIS call
 * created the entry.
 */
async function writeIfAbsent(path: string, text: string): Promise<boolean> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  tempCounter += 1;
  const temp = join(directory, `.tmp-${String(tempCounter)}-${sha256Hex(text).slice(0, 12)}`);
  try {
    // `wx`: a clash on the temp name itself is an error, never mistaken for losing the race below.
    await writeFile(temp, text, { encoding: 'utf8', flag: 'wx' });
    try {
      await link(temp, path);
      return true;
    } catch (error) {
      if (hasCode(error, 'EEXIST')) return false;
      throw error;
    }
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

/**
 * A directory-backed store for development and tests (docs/adr/0020). Anyone with filesystem access can read every
 * org's files, so it is NOT a production multi-tenant store; a database store with row-level security is the
 * hand-off. Atomicity is tested within one process on one filesystem; cross-process races, other filesystems
 * (it needs hard links) and crash durability (no fsync) are not established.
 */
export function createFileRecordingStore(options: FileStoreOptions): RecordingStore {
  const root = options.root;

  function bind(orgId: string): OrgRecordingStore {
    return {
      orgId,
      async get(key) {
        assertRecordingKey(key);
        const bound = {
          recordingId: key.recordingId,
          requestHash: key.requestHash,
          sampleIndex: key.sampleIndex,
        };
        const entry = await readEntry(entryPath(root, orgId, bound));
        if (entry === null) return null;
        verifyEntry(entry, { orgId, ...bound });
        return entry;
      },
      async putIfAbsent(recording) {
        const entry = buildEntry(orgId, recording);
        const path = entryPath(root, orgId, entry);
        const text = serializeEntry(entry);
        if (await writeIfAbsent(path, text)) {
          // Re-read from the text, so the caller gets a fresh copy, exactly what a later `get` returns.
          return { stored: true, entry: parseEntry(text) };
        }
        const winner = await readEntry(path);
        if (winner === null) throw new Error('recording disappeared during write');
        verifyEntry(winner, entry);
        return { stored: false, entry: winner };
      },
    };
  }

  return {
    forOrg(orgId) {
      assertOrgId(orgId);
      return bind(orgId);
    },
  };
}
