import { describe, expect, expectTypeOf, it } from 'vitest';

import * as root from './index.js';
import { createFileRecordingStore, createMemoryRecordingStore } from './index.js';
import type { OrgRecordingStore, RecordingStore } from './index.js';
import * as testing from './testing/index.js';

const ORG = '0191a2b3-c4d5-7e6f-8a9b-0c1d2e3f4a5b';

// The requirement, written out by hand. Adding an export means adding it here on purpose.
const ROOT_EXPORTS = [
  'CacheMissError',
  'FINISH_REASONS',
  'InvalidRecordingKeyError',
  'MAX_SAMPLE_INDEX',
  'PROVIDER_ERROR_KINDS',
  'ProviderError',
  'REQUEST_KEY_VERSION',
  'RecordingIntegrityError',
  'RequestValidationError',
  'canonicalCallBytes',
  'canonicalRequestDocument',
  'canonicalResponseBytes',
  'canonicalResponseString',
  'createFileRecordingStore',
  'createMemoryRecordingStore',
  'createProvider',
  'parseProviderRequest',
  'parseProviderResponse',
  'providerRequestSchema',
  'providerResponseSchema',
  'requestHash',
  'systemClock',
];

const TESTING_EXPORTS = ['createFakeProvider', 'createInspectableMemoryRecordingStore'];

const INTERNALS = [
  'providerIdSchema',
  'withoutUndefined',
  'entryPath',
  'buildEntry',
  'parseEntry',
  'serializeEntry',
  'verifyEntry',
  'entrySchema',
  'newRecordingSchema',
  'assertOrgId',
  'assertRecordingKey',
  'assertRecordingId',
  'assertSampleIndex',
  'attempt',
];

describe('public API (A1)', () => {
  it('A1a: the root entry exports exactly the listed values', () => {
    expect(Object.keys(root).sort()).toEqual([...ROOT_EXPORTS].sort());
  });

  it('A1b: the testing entry exports exactly the listed values', () => {
    expect(Object.keys(testing).sort()).toEqual([...TESTING_EXPORTS].sort());
  });

  it('A1c: no internal helper is exported from either entry', () => {
    const exported = new Set([...Object.keys(root), ...Object.keys(testing)]);
    for (const name of INTERNALS) expect(exported.has(name)).toBe(false);
  });

  it('A1d: the public memory store has no test hooks at runtime', () => {
    const store = createMemoryRecordingStore();
    expect(Object.keys(store)).toEqual(['forOrg']);
    expect(Object.keys(store.forOrg(ORG)).sort()).toEqual(['get', 'orgId', 'putIfAbsent']);
  });

  it('A1e: the public file store has no test hooks at runtime', () => {
    const store = createFileRecordingStore({ root: '/nonexistent/never-created' });
    expect(Object.keys(store)).toEqual(['forOrg']);
    expect(Object.keys(store.forOrg(ORG)).sort()).toEqual(['get', 'orgId', 'putIfAbsent']);
  });

  it('A1f: the public store types have no dump, writeRaw, count or readRaw', () => {
    type PublicMemory = ReturnType<typeof createMemoryRecordingStore>;
    type PublicFile = ReturnType<typeof createFileRecordingStore>;
    expectTypeOf<PublicMemory>().toEqualTypeOf<RecordingStore>();
    expectTypeOf<PublicFile>().toEqualTypeOf<RecordingStore>();
    expectTypeOf<ReturnType<RecordingStore['forOrg']>>().toEqualTypeOf<OrgRecordingStore>();
    expectTypeOf<PublicMemory>().not.toHaveProperty('dump');
    expectTypeOf<PublicMemory>().not.toHaveProperty('writeRaw');
    expectTypeOf<PublicMemory>().not.toHaveProperty('count');
    expectTypeOf<PublicMemory>().not.toHaveProperty('readRaw');
    expectTypeOf<PublicFile>().not.toHaveProperty('dump');
    expectTypeOf<PublicFile>().not.toHaveProperty('writeRaw');
    expectTypeOf<PublicFile>().not.toHaveProperty('count');
    expectTypeOf<PublicFile>().not.toHaveProperty('readRaw');
    expectTypeOf<OrgRecordingStore>().not.toHaveProperty('dump');
    expectTypeOf<OrgRecordingStore>().not.toHaveProperty('writeRaw');
  });

  it('A1g: the inspectable memory store (testing only) has the hooks, and only those', () => {
    const store = testing.createInspectableMemoryRecordingStore();
    expect(Object.keys(store).sort()).toEqual(['count', 'dump', 'forOrg', 'readRaw', 'writeRaw']);
  });
});
