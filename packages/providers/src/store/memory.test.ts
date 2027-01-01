import { describeStoreContract } from '../../test-support/store-contract.js';
import type { StoreHarness } from '../../test-support/store-contract.js';
import { createInspectableMemoryRecordingStore } from './memory.js';

describeStoreContract('memory', () => {
  const memory = createInspectableMemoryRecordingStore();
  const harness: StoreHarness = {
    store: memory,
    readRaw: (orgId, key) => Promise.resolve(memory.readRaw(orgId, key)),
    writeRaw: (orgId, key, text) => {
      memory.writeRaw(orgId, key, text);
      return Promise.resolve();
    },
    dumpAll: () => Promise.resolve(memory.dump().join('\n')),
    entryCount: () => Promise.resolve(memory.count()),
    isUntouched: () => Promise.resolve(memory.count() === 0),
    cleanup: () => Promise.resolve(),
  };
  return Promise.resolve(harness);
});
