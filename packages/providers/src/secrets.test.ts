import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';

import pino from 'pino';
import { afterAll, describe, expect, expectTypeOf, it } from 'vitest';

import { containsCanary, filesContaining } from '../test-support/canary-scan.js';
import { CANARY, minimalRequest, toolLoopRequests } from '../test-support/fixtures.js';
import { ORG_A, sampleResponse } from '../test-support/store-contract.js';
import {
  PROVIDER_ERROR_KINDS,
  ProviderError,
  createFileRecordingStore,
  createProvider,
} from './index.js';
import type {
  CallContext,
  CallMeta,
  NewRecording,
  ProviderAdapter,
  ProviderErrorInit,
  ProviderRequest,
  ProviderResponse,
  RecordedEntry,
  RecordingMeta,
  OrgRecordingStore,
} from './index.js';
import { createInspectableMemoryRecordingStore } from './store/memory.js';
import { createFakeProvider } from './testing/fake-provider.js';

const madeDirs: string[] = [];
afterAll(async () => {
  await Promise.all(madeDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function freshRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dg-secrets-'));
  madeDirs.push(dir);
  return join(dir, 'store');
}

const GREETING: ProviderResponse = sampleResponse('Hello, world');

function adapter(id: string, complete: ProviderAdapter['complete']): ProviderAdapter {
  return { id, complete };
}

/** Raw errors such as an SDK would throw, each carrying the canary somewhere a careless wrapper might copy it. */
function rawErrors(): Error[] {
  return [
    new Error(`upstream said ${CANARY}`),
    new Error('outer failure', { cause: new Error(`inner cause ${CANARY}`) }),
    Object.assign(new Error('http failure'), { response: { headers: { authorization: CANARY } } }),
  ];
}

interface Scenario {
  errors: ProviderError[];
  fake: ReturnType<typeof createFakeProvider>;
}

/**
 * One record-mode session that hits every path a secret could leak through: a success, each of the 7 injected
 * failure kinds, 3 raw inner errors carrying the canary, and a response that smuggles the canary in a `headers` key.
 */
async function exercise(org: OrgRecordingStore): Promise<Scenario> {
  const fake = createFakeProvider({
    apiKey: CANARY,
    headers: { authorization: `Bearer ${CANARY}`, 'x-api-key': CANARY },
  });
  const record = (inner: ProviderAdapter) =>
    createProvider({ mode: 'record', inner, store: org, recordingId: 'rec-1' });
  const errors: ProviderError[] = [];
  const attempt = async (inner: ProviderAdapter, sampleIndex: number): Promise<void> => {
    try {
      await record(inner).complete(minimalRequest(), { sampleIndex });
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      errors.push(error);
    }
  };

  await record(fake).complete(minimalRequest(), { sampleIndex: 0 });
  let sampleIndex = 1;
  for (const kind of PROVIDER_ERROR_KINDS) {
    fake.failWith(kind, { httpStatus: 503 });
    await attempt(fake, sampleIndex++);
  }
  for (const error of rawErrors()) {
    await attempt(
      adapter('raw', () => Promise.reject(error)),
      sampleIndex++,
    );
  }
  const leaky = { ...GREETING, headers: { authorization: CANARY } } as unknown as ProviderResponse;
  await attempt(
    adapter('leaky', () => Promise.resolve(leaky)),
    sampleIndex,
  );
  return { errors, fake };
}

/** Every text form of an error that a log line or a response body could carry. */
function textsOf(error: Error): string[] {
  return [
    error.message,
    error.stack ?? '',
    JSON.stringify(error),
    inspect(error, { depth: null, showHidden: true }),
  ];
}

describe('secrets (X1)', () => {
  it('X1a: with the canary as key and header values, nothing anywhere in the memory store or in a thrown error holds it', async () => {
    const store = createInspectableMemoryRecordingStore();
    const { errors, fake } = await exercise(store.forOrg(ORG_A));
    expect(errors).toHaveLength(11);
    expect(store.count()).toBe(1);
    expect(containsCanary(store.dump().join('\n'))).toBe(false);
    expect(containsCanary(JSON.stringify(fake.calls))).toBe(false);
    for (const error of errors) {
      for (const text of textsOf(error)) expect(containsCanary(text)).toBe(false);
    }
  });

  it('X1a: the same for every byte and every file name under a file-store root', async () => {
    const root = await freshRoot();
    const { errors } = await exercise(createFileRecordingStore({ root }).forOrg(ORG_A));
    expect(errors).toHaveLength(11);
    expect(await filesContaining(root, 'driftguard.recording')).toHaveLength(1);
    expect(await filesContaining(root)).toEqual([]);
    for (const error of errors) {
      for (const text of textsOf(error)) expect(containsCanary(text)).toBe(false);
    }
  });
});

describe('secrets through pino (X1b)', () => {
  const ALLOWED_KEYS = new Set([
    'type',
    'message',
    'stack',
    'kind',
    'retryable',
    'provider',
    'httpStatus',
    'retryAfterMs',
  ]);

  it("X1b: pino's err serializer output for every thrown error has no canary, no cause and only known keys", async () => {
    const { errors } = await exercise(createInspectableMemoryRecordingStore().forOrg(ORG_A));
    expect(errors).toHaveLength(11);
    for (const error of errors) {
      const serialized = pino.stdSerializers.err(error);
      expect(containsCanary(JSON.stringify(serialized))).toBe(false);
      const keys = Object.keys(serialized);
      expect(keys).not.toContain('cause');
      for (const key of keys) expect(ALLOWED_KEYS.has(key)).toBe(true);
      for (const key of ['type', 'message', 'stack', 'kind', 'retryable', 'provider']) {
        expect(keys).toContain(key);
      }
      expect(serialized.type).toBe('ProviderError');
    }
  });

  it('X1b: a real pino logger writing to an in-memory stream never sees the canary', async () => {
    const { errors } = await exercise(createInspectableMemoryRecordingStore().forOrg(ORG_A));
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
    for (const err of errors) logger.error({ err }, 'provider call failed');
    expect(lines).toHaveLength(11);
    expect(lines.every((line) => line.includes('"type":"ProviderError"'))).toBe(true);
    expect(containsCanary(lines.join('\n'))).toBe(false);
  });

  it('X1b control: the same serializer and logger DO show the canary for the RAW inner errors', () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
    const message = new Error(`upstream said ${CANARY}`);
    const cause = new Error('outer failure', { cause: new Error(`inner cause ${CANARY}`) });
    expect(containsCanary(JSON.stringify(pino.stdSerializers.err(message)))).toBe(true);
    expect(containsCanary(JSON.stringify(pino.stdSerializers.err(cause)))).toBe(true);
    logger.error({ err: message }, 'raw');
    expect(containsCanary(lines.join('\n'))).toBe(true);
  });
});

/** Key paths of a JSON document; arrays contribute `[]`. Subtrees in `opaque` are free JSON: the path only. */
const OPAQUE_PATHS = new Set([
  'request.messages[].content[].arguments',
  'request.messages[].content[].content',
  'request.tools[].inputSchema',
  'request.responseFormat.schema',
  'response.toolCalls[].arguments',
]);

function collectPaths(value: unknown, path: string, out: Set<string>): void {
  if (path !== '') out.add(path);
  if (OPAQUE_PATHS.has(path)) return;
  if (Array.isArray(value)) {
    for (const item of value) collectPaths(item, `${path}[]`, out);
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      collectPaths(item, path === '' ? key : `${path}.${key}`, out);
    }
  }
}

const ALLOWED_ENTRY_PATHS = new Set([
  'format',
  'v',
  'orgId',
  'recordingId',
  'requestHash',
  'sampleIndex',
  'request',
  'request.provider',
  'request.model',
  'request.system',
  'request.messages',
  'request.messages[]',
  'request.messages[].role',
  'request.messages[].content',
  'request.messages[].content[]',
  'request.messages[].content[].type',
  'request.messages[].content[].text',
  'request.messages[].content[].id',
  'request.messages[].content[].name',
  'request.messages[].content[].arguments',
  'request.messages[].content[].toolCallId',
  'request.messages[].content[].content',
  'request.messages[].content[].isError',
  'request.tools',
  'request.tools[]',
  'request.tools[].name',
  'request.tools[].description',
  'request.tools[].inputSchema',
  'request.toolChoice',
  'request.params',
  'request.params.temperature',
  'request.params.topP',
  'request.params.maxOutputTokens',
  'request.params.seed',
  'request.params.stop',
  'request.params.stop[]',
  'request.responseFormat',
  'request.responseFormat.type',
  'response',
  'response.text',
  'response.toolCalls',
  'response.toolCalls[]',
  'response.toolCalls[].id',
  'response.toolCalls[].name',
  'response.toolCalls[].arguments',
  'response.finishReason',
  'response.usage',
  'response.usage.inputTokens',
  'response.usage.outputTokens',
  'response.resolvedModel',
  'meta',
  'meta.recordedAt',
  'meta.latencyMs',
  'meta.adapter',
]);

describe('stored entries (X1c)', () => {
  it('X1c: every key path in every stored entry is in the literal allowlist', async () => {
    const store = createInspectableMemoryRecordingStore();
    const fake = createFakeProvider().enqueue(
      {
        text: '',
        toolCalls: [{ id: 'call_9', name: 'get_weather', arguments: { city: 'Bergen' } }],
        finishReason: 'tool_calls',
        usage: { inputTokens: 10, outputTokens: 4 },
        resolvedModel: 'fake-model-1',
      },
      GREETING,
    );
    const record = createProvider({
      mode: 'record',
      inner: fake,
      store: store.forOrg(ORG_A),
      recordingId: 'rec-1',
    });
    await record.complete(toolLoopRequests()[2], { sampleIndex: 0 });
    await record.complete(minimalRequest(), { sampleIndex: 0 });
    const documents = store.dump().map((text) => JSON.parse(text) as unknown);
    expect(documents).toHaveLength(2);
    const seen = new Set<string>();
    for (const document of documents) collectPaths(document, '', seen);
    expect([...seen].filter((path) => !ALLOWED_ENTRY_PATHS.has(path))).toEqual([]);
    // Not vacuous: the rich entry really exercised the nested shapes.
    for (const path of [
      'request.messages[].content[].toolCallId',
      'request.tools[].inputSchema',
      'response.toolCalls[].id',
      'meta.adapter',
    ]) {
      expect(seen.has(path)).toBe(true);
    }
  });
});

describe('leaky adapters (X2)', () => {
  it('X2a: a response with a headers key is refused as ProviderError(unknown) and nothing is stored', async () => {
    const store = createInspectableMemoryRecordingStore();
    const leaky = {
      ...GREETING,
      headers: { authorization: CANARY },
    } as unknown as ProviderResponse;
    const provider = createProvider({
      mode: 'record',
      inner: adapter('leaky', () => Promise.resolve(leaky)),
      store: store.forOrg(ORG_A),
      recordingId: 'rec-1',
    });
    const error = await provider
      .complete(minimalRequest(), { sampleIndex: 0 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('unknown');
    expect(store.count()).toBe(0);
    expect(containsCanary(store.dump().join('\n'))).toBe(false);
  });

  it('X2b: a canary hidden one level deeper (inside a tool call) is refused too, on the file store', async () => {
    const root = await freshRoot();
    const deep = {
      ...GREETING,
      toolCalls: [{ id: 'c1', name: 'f', arguments: {}, secret: CANARY }],
    } as unknown as ProviderResponse;
    const provider = createProvider({
      mode: 'record',
      inner: adapter('leaky', () => Promise.resolve(deep)),
      store: createFileRecordingStore({ root }).forOrg(ORG_A),
      recordingId: 'rec-1',
    });
    const error = await provider
      .complete(minimalRequest(), { sampleIndex: 0 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(await filesContaining(root)).toEqual([]);
    expect(await filesContaining(root, 'driftguard.recording')).toEqual([]);
  });

  it('X2c control: a canary planted directly in a file under the store root IS found by the scanner', async () => {
    const root = await freshRoot();
    const dir = join(root, 'v1', 'orgs', ORG_A, 'recordings', 'rec-1');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'planted.json'), JSON.stringify({ note: CANARY }), 'utf8');
    await writeFile(join(dir, 'clean.json'), '{}', 'utf8');
    expect(await filesContaining(root)).toEqual([`v1/orgs/${ORG_A}/recordings/rec-1/planted.json`]);
  });
});

describe('type-level key sets (X3)', () => {
  it('X3: the public request, response, entry and error-init types have exactly these keys and no secret-shaped key', () => {
    expectTypeOf<keyof ProviderRequest>().toEqualTypeOf<
      | 'provider'
      | 'model'
      | 'system'
      | 'messages'
      | 'tools'
      | 'toolChoice'
      | 'params'
      | 'responseFormat'
    >();
    expectTypeOf<keyof ProviderResponse>().toEqualTypeOf<
      'text' | 'toolCalls' | 'finishReason' | 'usage' | 'resolvedModel'
    >();
    expectTypeOf<keyof CallContext>().toEqualTypeOf<
      'sampleIndex' | 'signal' | 'timeoutMs' | 'traceId'
    >();
    expectTypeOf<keyof NewRecording>().toEqualTypeOf<
      'recordingId' | 'requestHash' | 'sampleIndex' | 'request' | 'response' | 'meta'
    >();
    expectTypeOf<keyof RecordedEntry>().toEqualTypeOf<
      | 'format'
      | 'v'
      | 'orgId'
      | 'recordingId'
      | 'requestHash'
      | 'sampleIndex'
      | 'request'
      | 'response'
      | 'meta'
    >();
    expectTypeOf<keyof RecordingMeta>().toEqualTypeOf<'recordedAt' | 'latencyMs' | 'adapter'>();
    expectTypeOf<keyof CallMeta>().toEqualTypeOf<
      'origin' | 'requestHash' | 'latencyMs' | 'recordedLatencyMs'
    >();
    expectTypeOf<keyof ProviderErrorInit>().toEqualTypeOf<
      'kind' | 'provider' | 'httpStatus' | 'retryAfterMs'
    >();
    type Secretish = 'apiKey' | 'headers' | 'authorization' | 'baseUrl' | 'token' | 'password';
    expectTypeOf<Extract<keyof ProviderRequest, Secretish>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof RecordedEntry, Secretish>>().toEqualTypeOf<never>();
    expectTypeOf<Extract<keyof CallContext, Secretish>>().toEqualTypeOf<never>();
    expect(true).toBe(true);
  });
});
