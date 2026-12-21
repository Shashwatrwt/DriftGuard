import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { addressBook, openStack, uniqueEmail } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N26 (spec §5.3, T11): the limiter's bucket is the real connection address (or, behind a proxy, the address the
 * proxy appended), never a header the client can write. Each "client" is a real source address (127.x.y.z are all
 * local on Linux), so these are real separate callers, not simulated ones. Sign-in allows 3 per 10 s per address.
 */
const next = addressBook(16);
const HEADER = 'x-driftguard-client-ip';

function attempt(stack: Stack, from: string, headers: Record<string, string> = {}) {
  return stack.json(
    'POST',
    '/api/auth/sign-in/email',
    { email: uniqueEmail('nobody'), password: 'wrong password 123' },
    { from, headers },
  );
}

describe('N26: no trusted proxy', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await openStack();
  });
  afterAll(async () => {
    await stack.close();
  });

  it('a caller who rotates spoofed client-IP and X-Forwarded-For values is still limited by their real address', async () => {
    const from = next();
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await attempt(stack, from, {
        [HEADER]: `203.0.113.${String(10 + i)}`,
        'x-forwarded-for': `198.51.100.${String(10 + i)}, 192.0.2.${String(i)}`,
      });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([401, 401, 401, 429, 429]);
  });

  it("a second real address is unaffected, even when it sends the first one's address as its header", async () => {
    const first = next();
    const second = next();
    for (let i = 0; i < 4; i += 1) await attempt(stack, first);
    expect((await attempt(stack, first)).status).toBe(429); // the first address is exhausted
    expect((await attempt(stack, second)).status).toBe(401);
    expect((await attempt(stack, second, { [HEADER]: first })).status).toBe(401);
  });

  it("a caller cannot exhaust a victim's bucket by spoofing the victim's address", async () => {
    const attacker = next();
    const victim = next();
    for (let i = 0; i < 6; i += 1)
      await attempt(stack, attacker, { [HEADER]: victim, 'x-forwarded-for': victim });
    expect((await attempt(stack, attacker)).status).toBe(429); // the attacker's own bucket is the one that filled
    expect((await attempt(stack, victim)).status).toBe(401); // the victim's bucket is untouched
    expect((await attempt(stack, victim)).status).toBe(401);
    expect((await attempt(stack, victim)).status).toBe(401);
    expect((await attempt(stack, victim)).status).toBe(429); // and it fills only through the victim's own requests
  });
});

describe('N26: one trusted proxy hop (TRUST_PROXY_HOPS = 1)', () => {
  let stack: Stack;
  beforeAll(async () => {
    stack = await openStack({ trustProxyHops: 1 });
  });
  afterAll(async () => {
    await stack.close();
  });

  it('the bucket is the address the proxy appended; entries the client put before it change nothing', async () => {
    const proxy = next(); // the socket peer is the proxy; every request below comes from it
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const res = await attempt(stack, proxy, {
        'x-forwarded-for': `10.9.9.${String(i)}, 203.0.113.50`,
        [HEADER]: `10.8.8.${String(i)}`,
      });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  it('a different address appended by the proxy is a different caller, through the same proxy connection address', async () => {
    const proxy = next();
    for (let i = 0; i < 4; i += 1)
      await attempt(stack, proxy, { 'x-forwarded-for': '203.0.113.60' });
    expect((await attempt(stack, proxy, { 'x-forwarded-for': '203.0.113.60' })).status).toBe(429);
    expect((await attempt(stack, proxy, { 'x-forwarded-for': '203.0.113.61' })).status).toBe(401);
  });
});
