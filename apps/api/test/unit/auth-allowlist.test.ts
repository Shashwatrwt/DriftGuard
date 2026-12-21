import { randomBytes } from 'node:crypto';

import { createAuth } from '@driftguard/auth';
import type { AuthInstance } from '@driftguard/auth';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AUTH_ALLOWLIST, isAllowedAuthRequest } from '../../src/http/auth-allowlist.js';
import { listen } from '../support/http.js';
import type { HttpResult, TestServer } from '../support/http.js';
import { JSON_HEADERS, ORIGIN, openStubApp } from '../support/stub-app.js';
import type { StubApp } from '../support/stub-app.js';

/**
 * N18 (spec §8, T14): every Better Auth endpoint outside the six-item allowlist answers 404, and so does every
 * spelling of an allowed path that is not byte-identical to it. The inventory comes from a real Better Auth
 * instance (probe U4's method), not from a list typed here. The handler is the REAL one, wrapped in a spy, so the
 * tests can show that a refused request never reached it: the allowlist is what refuses, not Better Auth.
 */
const SIX: readonly (readonly [string, string])[] = [
  ['POST', '/api/auth/sign-up/email'],
  ['POST', '/api/auth/sign-in/email'],
  ['POST', '/api/auth/sign-out'],
  ['GET', '/api/auth/get-session'],
  ['GET', '/api/auth/verify-email'],
  ['POST', '/api/auth/send-verification-email'],
];

interface EndpointLike {
  path?: string;
  options?: { method?: string | string[] };
}

let instance: AuthInstance;
let stub: StubApp;
beforeAll(async () => {
  instance = createAuth({
    // Lazy pool: nothing connects unless a request needs the database. The requests in this file do not.
    databaseUrl: 'postgres://placeholder:placeholder@127.0.0.1:1/placeholder',
    secret: randomBytes(32).toString('hex'),
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    production: false,
    sendVerificationEmail: () => undefined,
  });
  stub = await openStubApp({ handler: (req, res) => instance.handler(req, res) });
});
afterAll(async () => {
  await stub.close();
  await instance.close();
});

function inventory(): { method: string; path: string }[] {
  const api = instance.auth.api as unknown as Record<string, EndpointLike>;
  const rows: { method: string; path: string }[] = [];
  for (const endpoint of Object.values(api)) {
    if (endpoint.path === undefined) continue;
    const methods = endpoint.options?.method;
    for (const method of Array.isArray(methods) ? methods : [methods ?? 'GET']) {
      // `/callback/:id` and `/reset-password/:token` need a concrete value to be requested.
      rows.push({ method, path: `/api/auth${endpoint.path.replace(/:\w+/g, 'x')}` });
    }
  }
  return rows;
}

function send(method: string, path: string): Promise<HttpResult> {
  const hasBody = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
  return stub.server.request({
    method,
    path,
    headers: JSON_HEADERS,
    ...(hasBody ? { body: '{}' } : {}),
  });
}

describe('N18: the allowlist, on its own', () => {
  it('names exactly the six endpoints, and matches on (method, raw path)', () => {
    expect(AUTH_ALLOWLIST.size).toBe(6);
    for (const [method, path] of SIX) expect(isAllowedAuthRequest(method, path)).toBe(true);
    expect(isAllowedAuthRequest('POST', '/api/auth/get-session')).toBe(false);
    expect(isAllowedAuthRequest('GET', '/api/auth/sign-in/email')).toBe(false);
    expect(isAllowedAuthRequest('POST', '/api/auth/sign-in/email?x=1')).toBe(true); // query is not part of the path
  });
});

describe('N18: through the real app and the real Better Auth handler', () => {
  it('the inventory is not vacuous and contains the six endpoints (U4)', () => {
    const have = new Set(inventory().map((e) => `${e.method} ${e.path}`));
    expect(have.size).toBeGreaterThan(6);
    for (const [method, path] of SIX) expect(have.has(`${method} ${path}`)).toBe(true);
  });

  it('every Better Auth endpoint outside the six answers 404 and never reaches the handler', async () => {
    const six = new Set(SIX.map(([m, p]) => `${m} ${p}`));
    const outside = inventory().filter((e) => !six.has(`${e.method} ${e.path}`));
    expect(outside.length).toBeGreaterThanOrEqual(26); // U4: 32 pairs, 6 allowed
    const before = stub.handled.length;
    for (const { method, path } of outside) {
      const res = await send(method, path);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect(stub.handled.length).toBe(before);
  });

  it('POST /get-session exists on Better Auth and is refused (the method is part of the match)', async () => {
    expect(inventory().some((e) => e.method === 'POST' && e.path === '/api/auth/get-session')).toBe(
      true,
    );
    const before = stub.handled.length;
    expect((await send('POST', '/api/auth/get-session')).status).toBe(404);
    expect(stub.handled.length).toBe(before);
  });

  it('every spelling of an allowed path that is not byte-identical fails closed', async () => {
    const before = stub.handled.length;
    let tried = 0;
    for (const [method, path] of SIX) {
      const variants = [
        `${path}/`,
        `/${path}`,
        path.replace('/api/auth/', '/api/auth//'),
        path.replace('/api/', '//api/'),
        path.replace('/api/auth/', '/api/auth/./'),
        path.replace('/api/auth/', '/api/x/../auth/'),
        path.replace('/api/auth/', '/api/auth/%2e/'),
        path.replace('/api/auth/', '/api/auth/%2E%2E/auth/'),
        path.replace('/api/auth/', '/api/auth%2F'),
        path.replace('/api/auth/', '/api%2Fauth/'),
        path.replace(/-/, '%2D'),
        path.replace(/(.*)\//, '$1%2F'),
        path.replace('api', '%61pi'),
        path.toUpperCase(),
        path.replace('/api/auth/', '/API/auth/'),
        path.replace('/api/auth/', '/api/AUTH/'),
        path.replace(/\/([a-z])/g, (_m, c: string) => `/${c.toUpperCase()}`),
        `/${path.slice(1).replace(/\//g, '\\')}`, // a valid request target (starts with /) that uses backslashes
        `${path}%00`,
        `${path};x=1`,
        `${path}%2e`,
        `${path}.`,
        `${path}%20`,
      ];
      for (const variant of variants) {
        tried += 1;
        const res = await send(method, variant);
        expect(res.status, `${method} ${variant}`).toBe(404);
      }
      // wrong methods on the right path
      for (const other of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
        if (other === method) continue;
        tried += 1;
        const res = await send(other, path);
        expect(res.status, `${other} ${path}`).toBe(404);
      }
    }
    expect(tried).toBe(SIX.length * (23 + 6)); // 23 spellings and 6 wrong methods per endpoint: guards a silently shrunk list
    expect(stub.handled.length).toBe(before);
  });

  it('control: the allowed requests DO reach the real handler, with the same string it routes on', async () => {
    const before = stub.handled.length;
    const res = await send('GET', '/api/auth/get-session');
    expect(res.status).not.toBe(404);
    expect(stub.handled.length).toBe(before + 1);
    expect(stub.handled.at(-1)?.url).toBe('/api/auth/get-session');
    const withQuery = await send('GET', '/api/auth/verify-email?token=not-a-token');
    expect(withQuery.status).not.toBe(404);
    expect(stub.handled.at(-1)?.url).toBe('/api/auth/verify-email?token=not-a-token');
  });

  describe('control: Better Auth itself would have answered the unlisted endpoints', () => {
    let bare: TestServer;
    beforeAll(async () => {
      const app = express();
      app.all('/api/auth/*splat', (req, res, next) => {
        instance.handler(req, res).catch(next);
      });
      bare = await listen(app);
    });
    afterAll(async () => {
      await bare.close();
    });

    it('GET /api/auth/ok is served when nothing sits in front of the handler', async () => {
      const raw = await bare.request({ path: '/api/auth/ok' });
      expect(raw.status).toBe(200);
      const viaApp = await send('GET', '/api/auth/ok');
      expect(viaApp.status).toBe(404);
    });
  });
});
