import type { Request, Response } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { clientIp } from '../../src/http/client-ip.js';
import { JSON_HEADERS, openStubApp } from '../support/stub-app.js';
import type { StubApp } from '../support/stub-app.js';

const HEADER = 'x-driftguard-client-ip';
const SIGN_IN = '/api/auth/sign-in/email';

describe('client IP header, no trusted proxy (TRUST_PROXY_HOPS = 0)', () => {
  let stub: StubApp;
  beforeAll(async () => {
    stub = await openStubApp();
  });
  afterAll(async () => {
    await stub.close();
  });

  it('overwrites a client-sent header with the socket address and ignores X-Forwarded-For', async () => {
    const res = await stub.server.request({
      method: 'POST',
      path: SIGN_IN,
      headers: { ...JSON_HEADERS, [HEADER]: '203.0.113.7', 'x-forwarded-for': '198.51.100.9' },
      body: '{}',
      from: '127.0.9.1',
    });
    expect(res.status).toBe(200);
    expect(stub.handled.at(-1)?.clientIp).toBe('127.0.9.1');
  });

  it('sets the header when the client sent none, per real source address', async () => {
    for (const from of ['127.0.9.2', '127.0.9.3']) {
      await stub.server.request({
        method: 'POST',
        path: SIGN_IN,
        headers: JSON_HEADERS,
        body: '{}',
        from,
      });
      expect(stub.handled.at(-1)?.clientIp).toBe(from);
    }
  });
});

describe('client IP header behind one proxy (TRUST_PROXY_HOPS = 1)', () => {
  let stub: StubApp;
  beforeAll(async () => {
    stub = await openStubApp({ trustProxyHops: 1 });
  });
  afterAll(async () => {
    await stub.close();
  });

  it('takes the address the proxy appended (rightmost X-Forwarded-For) and ignores what the client put before it', async () => {
    await stub.server.request({
      method: 'POST',
      path: SIGN_IN,
      headers: {
        ...JSON_HEADERS,
        [HEADER]: '203.0.113.7',
        'x-forwarded-for': '1.1.1.1, 2.2.2.2, 198.51.100.9',
      },
      body: '{}',
    });
    expect(stub.handled.at(-1)?.clientIp).toBe('198.51.100.9');
  });
});

describe('a request with no address at all', () => {
  it('is dropped: the header is never set to an empty value and next() is not called', () => {
    const destroy = vi.fn();
    const next = vi.fn();
    const req = {
      headers: { [HEADER]: 'forged' },
      ip: undefined,
      socket: { remoteAddress: undefined },
    };
    const res = { socket: { destroy } };
    clientIp()(req as unknown as Request, res as unknown as Response, next);
    expect(next).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledOnce();
  });
});
