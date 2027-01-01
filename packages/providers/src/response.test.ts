import { describe, expect, expectTypeOf, it } from 'vitest';

import { CANARY } from '../test-support/fixtures.js';
import { parseProviderResponse } from './response.js';
import type { ProviderResponse } from './response.js';

function valid(): ProviderResponse {
  return {
    text: 'It is 4 degrees.',
    toolCalls: [{ id: 'call_1', name: 'get_weather', arguments: { city: 'Oslo' } }],
    finishReason: 'tool_calls',
    usage: { inputTokens: 12, outputTokens: 7 },
    resolvedModel: 'fake-model-1-2027-01-01',
  };
}

describe('B3 response schema', () => {
  it('accepts a valid response and returns an equal value', () => {
    const result = parseProviderResponse(valid());
    expect(result).toEqual({ ok: true, value: valid() });
  });

  it('accepts null usage counts, null resolvedModel, empty text and no tool calls', () => {
    const input: ProviderResponse = {
      text: '',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: null, outputTokens: null },
      resolvedModel: null,
    };
    expect(parseProviderResponse(input)).toEqual({ ok: true, value: input });
  });

  it('accepts every finish reason including content_filter (an output-side filter)', () => {
    for (const finishReason of [
      'stop',
      'length',
      'tool_calls',
      'content_filter',
      'other',
    ] as const) {
      expect(parseProviderResponse({ ...valid(), finishReason }).ok).toBe(true);
    }
  });

  const bad: [string, unknown][] = [
    ['headers smuggled in', { ...valid(), headers: { authorization: `Bearer ${CANARY}` } }],
    ['request smuggled in', { ...valid(), request: { apiKey: CANARY } }],
    ['raw body smuggled in', { ...valid(), raw: CANARY }],
    [
      'unknown key in usage',
      { ...valid(), usage: { inputTokens: 1, outputTokens: 1, key: CANARY } },
    ],
    [
      'unknown key in a tool call',
      { ...valid(), toolCalls: [{ id: 'c', name: 'n', arguments: {}, token: CANARY }] },
    ],
    ['NUL in text', { ...valid(), text: `${CANARY}\u0000` }],
    ['lone surrogate in text', { ...valid(), text: `${CANARY}\udc00` }],
    ['negative token count', { ...valid(), usage: { inputTokens: -1, outputTokens: 1 } }],
    ['fractional token count', { ...valid(), usage: { inputTokens: 1.5, outputTokens: 1 } }],
    ['unknown finish reason', { ...valid(), finishReason: CANARY }],
    ['missing usage', { text: 'x', toolCalls: [], finishReason: 'stop', resolvedModel: null }],
    [
      'missing text',
      {
        toolCalls: [],
        finishReason: 'stop',
        usage: { inputTokens: 1, outputTokens: 1 },
        resolvedModel: null,
      },
    ],
    ['tool call without arguments', { ...valid(), toolCalls: [{ id: 'c', name: 'n' }] }],
    ['empty resolvedModel', { ...valid(), resolvedModel: '' }],
    ['text is not a string', { ...valid(), text: { value: CANARY } }],
    ['null', null],
    ['a string', CANARY],
  ];

  it.each(bad)('rejects: %s, and the issues carry no value', (_name, input) => {
    const result = parseProviderResponse(input);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.length).toBeGreaterThan(0);
    for (const issue of result.error) expect(Object.keys(issue).sort()).toEqual(['code', 'path']);
    expect(JSON.stringify(result.error)).not.toContain(CANARY);
  });

  it('the response type has exactly the documented keys', () => {
    expectTypeOf<keyof ProviderResponse>().toEqualTypeOf<
      'text' | 'toolCalls' | 'finishReason' | 'usage' | 'resolvedModel'
    >();
  });
});
