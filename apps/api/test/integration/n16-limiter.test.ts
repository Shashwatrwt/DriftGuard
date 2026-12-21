import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { HttpResult } from '../support/http.js';
import { recordProbe } from '../support/probe-log.js';
import { addressBook, openStack, signIn, TEST_PASSWORD, uniqueEmail } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N16 (sign-in part) and probe U5 (spec §0, §5.3): the limiter is on in the test environment, and the rules that
 * actually apply are the ones measured here, not the ones read from source. The limiter runs before validation, so
 * the requests need not be valid; they are anyway.
 */
const next = addressBook(14);
let stack: Stack;
beforeAll(async () => {
  stack = await openStack();
});
afterAll(async () => {
  await stack.close();
});

const retryAfter = (res: HttpResult): number => Number(res.headers['x-retry-after']);

function item(results: readonly HttpResult[], index: number): HttpResult {
  const found = results[index];
  if (found === undefined) throw new Error(`no response at index ${String(index)}`);
  return found;
}

describe('N16: sign-in limiter', () => {
  it('the 4th sign-in within the window from one address is 429 with X-Retry-After', async () => {
    const from = next();
    const results: HttpResult[] = [];
    for (let i = 0; i < 4; i += 1)
      results.push(await signIn(stack, from, uniqueEmail('nobody'), 'wrong password 123'));
    expect(results.map((r) => r.status)).toEqual([401, 401, 401, 429]);
    const retry = retryAfter(item(results, 3));
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(10);
    expect(item(results, 3).headers['content-type']).toContain('application/json');
    recordProbe('U5.control-sign-in-default', {
      statuses: results.map((r) => r.status),
      xRetryAfter: retry,
      rule: 'built-in 3 per 10 s (no custom rule configured for /sign-in/email)',
    });
  });
});

describe('U5: custom rules override the built-in ones', () => {
  it('/sign-up/email: 5 per 600 s, not the built-in 3 per 10 s', async () => {
    const from = next();
    const results: HttpResult[] = [];
    for (let i = 0; i < 6; i += 1) {
      results.push(
        await stack.json(
          'POST',
          '/api/auth/sign-up/email',
          { name: 'Limit', email: uniqueEmail('limit'), password: TEST_PASSWORD },
          { from },
        ),
      );
    }
    const statuses = results.map((r) => r.status);
    const retry = retryAfter(item(results, 5));
    recordProbe('U5.sign-up', {
      statuses,
      xRetryAfter: retry,
      configured: { window: 600, max: 5 },
      builtIn: { window: 10, max: 3 },
    });
    // The built-in rule would have refused the 4th request. It was served, so the custom rule replaced it.
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses[5]).toBe(429);
    expect(retry).toBeGreaterThan(590);
    expect(retry).toBeLessThanOrEqual(600);
  });

  it('/send-verification-email: 5 per 600 s, not the built-in 3 per 60 s', async () => {
    const from = next();
    const results: HttpResult[] = [];
    for (let i = 0; i < 6; i += 1) {
      results.push(
        await stack.json(
          'POST',
          '/api/auth/send-verification-email',
          { email: uniqueEmail('ghost') },
          { from },
        ),
      );
    }
    const statuses = results.map((r) => r.status);
    const retry = retryAfter(item(results, 5));
    recordProbe('U5.send-verification-email', {
      statuses,
      xRetryAfter: retry,
      configured: { window: 600, max: 5 },
      builtIn: { window: 60, max: 3 },
    });
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses[5]).toBe(429);
    expect(retry).toBeGreaterThan(590);
    expect(retry).toBeLessThanOrEqual(600);
  });

  it('the limiter counts per path: sign-in on the same address is unaffected by sign-up exhaustion', async () => {
    const from = next();
    for (let i = 0; i < 6; i += 1) {
      await stack.json(
        'POST',
        '/api/auth/sign-up/email',
        { name: 'L', email: uniqueEmail('limit'), password: TEST_PASSWORD },
        { from },
      );
    }
    const res = await signIn(stack, from, uniqueEmail('nobody'), 'wrong password 123');
    expect(res.status).toBe(401);
  });
});
