import type { ProviderRequest } from '../src/request.js';

/** A fake secret. It must never appear in an error message, a log line, a stored entry or a hash input. */
export const CANARY = 'sk-canary-7f3a9c2e41b8';

export function minimalRequest(): ProviderRequest {
  return {
    provider: 'fake',
    model: 'fake-model-1',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  };
}

export function fullRequest(): ProviderRequest {
  return {
    provider: 'fake',
    model: 'fake-model-1',
    system: 'You are terse.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'What is the weather in Oslo?' }] }],
    tools: [
      {
        name: 'get_weather',
        description: 'Current weather for a city.',
        inputSchema: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
      },
    ],
    toolChoice: 'auto',
    params: { temperature: 0.2, topP: 0.9, maxOutputTokens: 256, seed: 42, stop: ['END'] },
    responseFormat: { type: 'text' },
  };
}

/** Golden fixture 2: system, every param, a non-ASCII and an escaped string, a stop sequence with newlines. */
export function paramsRequest(): ProviderRequest {
  return {
    provider: 'fake',
    model: 'fake-model-1',
    system: 'Be brief.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Zürich: "quoted"' }] }],
    params: { temperature: 0.2, topP: 0.9, maxOutputTokens: 256, seed: 42, stop: ['END', '\n\n'] },
  };
}

/** The four golden fixtures, in the order of `test-support/golden/request-<n>.canonical.txt`. */
export function goldenRequests(): [
  ProviderRequest,
  ProviderRequest,
  ProviderRequest,
  ProviderRequest,
] {
  return [minimalRequest(), paramsRequest(), fullRequest(), toolLoopRequests()[2]];
}

/** Three turns of one tool loop: the second request carries the model's tool call and our result. */
export function toolLoopRequests(): [ProviderRequest, ProviderRequest, ProviderRequest] {
  const turn1 = fullRequest();
  const turn2: ProviderRequest = {
    ...turn1,
    messages: [
      ...turn1.messages,
      {
        role: 'assistant',
        content: [
          { type: 'tool_call', id: 'call_1', name: 'get_weather', arguments: { city: 'Oslo' } },
        ],
      },
      {
        role: 'tool',
        content: [{ type: 'tool_result', toolCallId: 'call_1', content: { tempC: 4 } }],
      },
    ],
  };
  const turn3: ProviderRequest = {
    ...turn2,
    messages: [
      ...turn2.messages,
      { role: 'assistant', content: [{ type: 'text', text: 'It is 4 degrees in Oslo.' }] },
      { role: 'user', content: [{ type: 'text', text: 'And in Bergen?' }] },
    ],
  };
  return [turn1, turn2, turn3];
}
