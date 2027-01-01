import type { JsonValue } from '@driftguard/core';

import type { ProviderRequest } from '../src/request.js';
import type { Rng } from './prng.js';

type Message = ProviderRequest['messages'][number];

const TEXTS = [
  'alpha',
  'beta gamma',
  'Zürich',
  '日本語',
  'emoji 😀',
  'quote " mark',
  'back\\slash',
  'new\nline',
  'tab\there',
  ' ',
  '',
];
const NON_EMPTY = TEXTS.filter((text) => text.length > 0);
const NAMES = ['get_weather', 'search', 'calc', 'lookup_user', 'Ünïcode_tool'];
const IDS = ['call_1', 'call_2', 'toolu_9x'];
const KEYS = ['a', 'b', 'c', 'type', 'properties', 'x1', 'Ü', 'required'];
const FLOATS = [0.1, -2.25, 3.5, 1e-7, 123456.789];

/** Random JSON of bounded depth. Magnitudes stay small so that `n + 1` is always a different double. */
export function randomJson(rng: Rng, depth = 0): JsonValue {
  switch (rng.int(depth >= 3 ? 5 : 7)) {
    case 0:
      return rng.pick(TEXTS);
    case 1:
      return rng.int(2_000_000) - 1_000_000;
    case 2:
      return rng.pick(FLOATS);
    case 3:
      return rng.bool();
    case 4:
      return null;
    case 5:
      return Array.from({ length: rng.int(4) }, () => randomJson(rng, depth + 1));
    default: {
      const entries = Array.from({ length: rng.int(4) }, (): [string, JsonValue] => [
        rng.pick(KEYS),
        randomJson(rng, depth + 1),
      ]);
      return Object.fromEntries(entries);
    }
  }
}

function randomMessage(rng: Rng): Message {
  const role = rng.pick(['user', 'assistant', 'tool'] as const);
  const parts = 1 + rng.int(2);
  if (role === 'user') {
    return {
      role,
      content: Array.from({ length: parts }, () => ({
        type: 'text' as const,
        text: rng.pick(TEXTS),
      })),
    };
  }
  if (role === 'assistant') {
    return {
      role,
      content: Array.from({ length: parts }, () =>
        rng.bool()
          ? { type: 'text' as const, text: rng.pick(TEXTS) }
          : {
              type: 'tool_call' as const,
              id: rng.pick(IDS),
              name: rng.pick(NAMES),
              arguments: randomJson(rng),
            },
      ),
    };
  }
  return {
    role,
    content: Array.from({ length: parts }, () => ({
      type: 'tool_result' as const,
      toolCallId: rng.pick(IDS),
      content: randomJson(rng),
      ...(rng.bool(0.3) ? { isError: rng.bool() } : {}),
    })),
  };
}

/** A schema-valid random request that exercises every optional field over many draws. */
export function randomRequest(rng: Rng): ProviderRequest {
  const tools = Array.from({ length: rng.int(4) }, () => ({
    name: rng.pick(NAMES),
    ...(rng.bool() ? { description: rng.pick(NON_EMPTY) } : {}),
    inputSchema: randomJson(rng),
  }));
  const params = {
    ...(rng.bool() ? { temperature: rng.pick([0, 0.2, 0.7, 1, 2]) } : {}),
    ...(rng.bool() ? { topP: rng.pick([0, 0.5, 0.9, 1]) } : {}),
    ...(rng.bool() ? { maxOutputTokens: 1 + rng.int(4096) } : {}),
    ...(rng.bool() ? { seed: rng.int(100_000) - 50_000 } : {}),
    ...(rng.bool() ? { stop: Array.from({ length: rng.int(3) }, () => rng.pick(NON_EMPTY)) } : {}),
  };
  const responseFormat = rng.pick([
    { type: 'text' as const },
    { type: 'json' as const },
    { type: 'json_schema' as const, name: rng.pick(NAMES), schema: randomJson(rng) },
  ]);
  return {
    provider: rng.pick(['fake', 'other-vendor']),
    model: rng.pick(['m-1', 'fake-model-2', 'vendor/model:v3']),
    ...(rng.bool() ? { system: rng.pick(NON_EMPTY) } : {}),
    messages: Array.from({ length: 1 + rng.int(4) }, () => randomMessage(rng)),
    ...(tools.length > 0 ? { tools } : {}),
    ...(rng.bool()
      ? {
          toolChoice: rng.bool()
            ? rng.pick(['auto', 'none', 'required'] as const)
            : { tool: rng.pick(NAMES) },
        }
      : {}),
    ...(rng.bool() ? { params } : {}),
    ...(rng.bool() ? { responseFormat } : {}),
  };
}

/** Rebuilds every plain object with its keys inserted in a random order (arrays keep their order). */
export function shuffleKeys(value: unknown, rng: Rng): unknown {
  if (Array.isArray(value)) return value.map((item) => shuffleKeys(item, rng));
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).map(
      ([key, item]) => [key, shuffleKeys(item, rng)] as const,
    );
    return Object.fromEntries(rng.shuffle(entries));
  }
  return value;
}

/** Counts objects (with 2+ keys) whose key order differs between two values of the same shape. */
export function countReorderedObjects(a: unknown, b: unknown): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.reduce<number>((sum, item, i) => sum + countReorderedObjects(item, b[i]), 0);
  }
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    const own = keysA.length >= 2 && keysA.join('\u0000') !== keysB.join('\u0000') ? 1 : 0;
    return (
      own +
      keysA.reduce(
        (sum, key) =>
          sum +
          countReorderedObjects(
            (a as Record<string, unknown>)[key],
            (b as Record<string, unknown>)[key],
          ),
        0,
      )
    );
  }
  return 0;
}
