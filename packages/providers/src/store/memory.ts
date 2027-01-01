import { buildEntry, parseEntry, serializeEntry, verifyEntry } from './entry.js';
import { assertOrgId, assertRecordingKey } from './keys.js';
import type { OrgRecordingStore, RecordingKey, RecordingStore } from './types.js';
import { attempt } from './util.js';

/**
 * The store plus hooks that only tests use. Exported from `@driftguard/providers/testing`, NEVER from the root:
 * `dump()` returns the entries of EVERY org, and `writeRaw` bypasses every check. Production code must not import
 * the testing entry (docs/adr/0020).
 */
export interface MemoryRecordingStore extends RecordingStore {
  /** Every stored canonical entry text, across ALL orgs, for scans. */
  dump(): string[];
  count(): number;
  readRaw(orgId: string, key: RecordingKey): string | null;
  /** Writes text as-is at a key, bypassing every check: how tests plant tampered or corrupt entries. */
  writeRaw(orgId: string, key: RecordingKey, text: string): void;
}

function slot(key: RecordingKey): string {
  return `${key.recordingId}/${key.requestHash}/${String(key.sampleIndex)}`;
}

/**
 * An in-process store for tests and for the replay path of a single process. Entries are held as canonical TEXT,
 * so a reader never shares a reference with the store or with another reader: every `get` parses fresh copies.
 * Org separation is the outer map: a key under one org is unreachable from another.
 */
export function createInspectableMemoryRecordingStore(): MemoryRecordingStore {
  const orgs = new Map<string, Map<string, string>>();

  function bucket(orgId: string): Map<string, string> {
    let existing = orgs.get(orgId);
    if (existing === undefined) {
      existing = new Map();
      orgs.set(orgId, existing);
    }
    return existing;
  }

  function bind(orgId: string): OrgRecordingStore {
    return {
      orgId,
      get: (key) =>
        attempt(() => {
          assertRecordingKey(key);
          const bound = {
            recordingId: key.recordingId,
            requestHash: key.requestHash,
            sampleIndex: key.sampleIndex,
          };
          const text = orgs.get(orgId)?.get(slot(bound));
          if (text === undefined) return null;
          const entry = parseEntry(text);
          verifyEntry(entry, { orgId, ...bound });
          return entry;
        }),
      putIfAbsent: (recording) =>
        attempt(() => {
          const entry = buildEntry(orgId, recording);
          const entries = bucket(orgId);
          const where = slot(entry);
          const existing = entries.get(where);
          if (existing !== undefined) {
            const winner = parseEntry(existing);
            verifyEntry(winner, entry);
            return { stored: false, entry: winner };
          }
          const text = serializeEntry(entry);
          entries.set(where, text);
          // Re-read so the caller gets a fresh copy, exactly what a later `get` would return.
          return { stored: true, entry: parseEntry(text) };
        }),
    };
  }

  return {
    forOrg(orgId) {
      assertOrgId(orgId);
      return bind(orgId);
    },
    dump: () => [...orgs.values()].flatMap((entries) => [...entries.values()]),
    count: () => [...orgs.values()].reduce((total, entries) => total + entries.size, 0),
    readRaw: (orgId, key) => orgs.get(orgId)?.get(slot(key)) ?? null,
    writeRaw(orgId, key, text) {
      bucket(orgId).set(slot(key), text);
    },
  };
}

/**
 * The public in-process store: exactly `RecordingStore`, an object with `forOrg` and nothing else at runtime. The
 * test hooks stay behind `createInspectableMemoryRecordingStore` in the testing entry.
 */
export function createMemoryRecordingStore(): RecordingStore {
  const inner = createInspectableMemoryRecordingStore();
  return { forOrg: (orgId) => inner.forOrg(orgId) };
}
