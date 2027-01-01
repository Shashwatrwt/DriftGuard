// The `@driftguard/providers/testing` subpath: test doubles for M3c (runner) and M4 (judge).
// PRODUCTION CODE MUST NEVER IMPORT THIS ENTRY: `createInspectableMemoryRecordingStore().dump()` returns the
// entries of every org, and `writeRaw` bypasses every check (docs/adr/0020; M3c adds a lint rule to the consumers).
export { createFakeProvider } from './fake-provider.js';
export { createInspectableMemoryRecordingStore } from '../store/memory.js';
export type { MemoryRecordingStore } from '../store/memory.js';
export type {
  FailureOptions,
  FakeCallRecord,
  FakeProvider,
  FakeProviderOptions,
  FakeResponder,
} from './fake-provider.js';
