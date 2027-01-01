import { describe, expect, expectTypeOf, it } from 'vitest';

import { CANARY, fullRequest, minimalRequest, toolLoopRequests } from '../test-support/fixtures.js';
import { RequestValidationError } from './errors.js';
import { parseProviderRequest } from './request.js';
import type { ProviderRequest } from './request.js';

function rejection(input: unknown): RequestValidationError {
  try {
    parseProviderRequest(input);
  } catch (error) {
    expect(error).toBeInstanceOf(RequestValidationError);
    return error as RequestValidationError;
  }
  return expect.unreachable('expected the request to be rejected');
}

describe('Q1 accepts well-formed requests', () => {
  it('accepts the minimal request and returns an equal value', () => {
    expect(parseProviderRequest(minimalRequest())).toEqual(minimalRequest());
  });

  it('accepts a request with system, tools, toolChoice, params and responseFormat', () => {
    expect(parseProviderRequest(fullRequest())).toEqual(fullRequest());
  });

  it('accepts all three turns of a tool loop', () => {
    for (const turn of toolLoopRequests()) expect(parseProviderRequest(turn)).toEqual(turn);
  });

  it('accepts an explicit undefined optional', () => {
    const input = { ...minimalRequest(), params: { temperature: undefined } };
    expect(() => parseProviderRequest(input)).not.toThrow();
  });

  it('accepts the boundary values of the numeric parameters', () => {
    for (const params of [
      { temperature: 0 },
      { temperature: 2 },
      { topP: 0 },
      { topP: 1 },
      { maxOutputTokens: 1 },
      { seed: 0 },
      { seed: -5 },
      { seed: Number.MAX_SAFE_INTEGER },
    ]) {
      expect(() => parseProviderRequest({ ...minimalRequest(), params })).not.toThrow();
    }
  });
});

describe('Q1 rejects everything else, and the error carries no value', () => {
  const base = minimalRequest();
  const cases: [string, unknown][] = [
    ['unknown top-level key', { ...base, extra: CANARY }],
    ['headers', { ...base, headers: { authorization: `Bearer ${CANARY}` } }],
    ['apiKey', { ...base, apiKey: CANARY }],
    ['baseUrl', { ...base, baseUrl: `https://${CANARY}.example.invalid` }],
    ['NaN temperature', { ...base, params: { temperature: Number.NaN } }],
    ['temperature above 2', { ...base, params: { temperature: 2.5 } }],
    ['negative temperature', { ...base, params: { temperature: -0.1 } }],
    ['Infinity topP', { ...base, params: { topP: Number.POSITIVE_INFINITY } }],
    ['non-integer seed', { ...base, params: { seed: 1.5 } }],
    ['unsafe seed', { ...base, params: { seed: 2 ** 60 } }],
    ['zero maxOutputTokens', { ...base, params: { maxOutputTokens: 0 } }],
    ['unknown params key', { ...base, params: { secret: CANARY } }],
    ['17 stop sequences', { ...base, params: { stop: Array.from({ length: 17 }, () => 'x') } }],
    ['string content shorthand', { ...base, messages: [{ role: 'user', content: CANARY }] }],
    [
      'system role inside messages',
      { ...base, messages: [{ role: 'system', content: [{ type: 'text', text: CANARY }] }] },
    ],
    [
      'tool_call part in a user message',
      {
        ...base,
        messages: [
          { role: 'user', content: [{ type: 'tool_call', id: 'c', name: 'n', arguments: {} }] },
        ],
      },
    ],
    [
      'text part in a tool message',
      { ...base, messages: [{ role: 'tool', content: [{ type: 'text', text: CANARY }] }] },
    ],
    ['empty content', { ...base, messages: [{ role: 'user', content: [] }] }],
    ['no messages', { ...base, messages: [] }],
    [
      'unknown key in a message',
      { ...base, messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }], id: CANARY }] },
    ],
    [
      'unknown key in a part',
      {
        ...base,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'x', cache: CANARY }] }],
      },
    ],
    [
      'tool_call without arguments',
      {
        ...base,
        messages: [{ role: 'assistant', content: [{ type: 'tool_call', id: 'c', name: 'n' }] }],
      },
    ],
    [
      'NUL in text',
      {
        ...base,
        messages: [{ role: 'user', content: [{ type: 'text', text: `${CANARY}\u0000` }] }],
      },
    ],
    [
      'lone surrogate in text',
      {
        ...base,
        messages: [{ role: 'user', content: [{ type: 'text', text: `${CANARY}\ud800` }] }],
      },
    ],
    ['uppercase provider id', { ...base, provider: 'Fake' }],
    ['provider id with a slash', { ...base, provider: 'a/b' }],
    ['empty model', { ...base, model: '' }],
    ['model over 200 characters', { ...base, model: 'm'.repeat(201) }],
    ['unknown toolChoice', { ...base, toolChoice: 'sometimes' }],
    ['unknown key in a tool', { ...base, tools: [{ name: 't', inputSchema: {}, apiKey: CANARY }] }],
    ['unknown responseFormat type', { ...base, responseFormat: { type: 'xml' } }],
    ['not an object', CANARY],
    ['null', null],
    ['an array', [base]],
  ];

  it.each(cases)('%s', (_name, input) => {
    const error = rejection(input);
    expect(error.issues.length).toBeGreaterThan(0);
    // Paths and codes only, and none of the values we planted.
    for (const issue of error.issues) expect(Object.keys(issue).sort()).toEqual(['code', 'path']);
    expect(JSON.stringify(error.issues)).not.toContain(CANARY);
    expect(error.message).not.toContain(CANARY);
    expect(error.stack ?? '').not.toContain(CANARY);
  });

  it('throws the typed error, not a raw Zod error', () => {
    expect(rejection({ ...base, extra: 1 }).name).toBe('RequestValidationError');
  });

  it('does not mutate its input', () => {
    const input = Object.freeze(fullRequest());
    expect(() => parseProviderRequest(input)).not.toThrow();
  });
});

describe('Q1 the request type has no field for a credential or transport detail', () => {
  it('has exactly the documented top-level keys', () => {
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
  });
});
