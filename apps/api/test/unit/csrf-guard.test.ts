import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkCsrf } from '../../src/http/csrf-guard.js';
import { parseJson } from '../support/http.js';
import { JSON_HEADERS, ORIGIN, openStubApp } from '../support/stub-app.js';
import type { StubApp } from '../support/stub-app.js';

const TRUSTED = new Set([ORIGIN]);

describe('checkCsrf (spec §5.2 layer 2)', () => {
  const cases: [string, Record<string, string>, 'ok' | 'origin' | 'content-type'][] = [
    ['trusted Origin + JSON', { origin: ORIGIN, 'content-type': 'application/json' }, 'ok'],
    [
      'JSON with charset',
      { origin: ORIGIN, 'content-type': 'application/json; charset=utf-8' },
      'ok',
    ],
    ['JSON upper case', { origin: ORIGIN, 'content-type': 'Application/JSON' }, 'ok'],
    [
      'no Origin, Sec-Fetch-Site same-origin',
      { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      'ok',
    ],
    [
      'cross-origin Origin',
      { origin: 'https://evil.example', 'content-type': 'application/json' },
      'origin',
    ],
    ['Origin: null', { origin: 'null', 'content-type': 'application/json' }, 'origin'],
    ['empty Origin', { origin: '', 'content-type': 'application/json' }, 'origin'],
    [
      'trusted Origin with trailing slash',
      { origin: `${ORIGIN}/`, 'content-type': 'application/json' },
      'origin',
    ],
    [
      'same host, other scheme',
      { origin: 'https://localhost:3000', 'content-type': 'application/json' },
      'origin',
    ],
    [
      'same host, other port',
      { origin: 'http://localhost:3001', 'content-type': 'application/json' },
      'origin',
    ],
    [
      'trusted host as a prefix',
      { origin: `${ORIGIN}.evil.example`, 'content-type': 'application/json' },
      'origin',
    ],
    [
      'no Origin, Sec-Fetch-Site cross-site',
      { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
      'origin',
    ],
    [
      'no Origin, Sec-Fetch-Site same-site',
      { 'sec-fetch-site': 'same-site', 'content-type': 'application/json' },
      'origin',
    ],
    ['no Origin, no Sec-Fetch-Site (curl-like)', { 'content-type': 'application/json' }, 'origin'],
    [
      'trusted Origin, text/plain',
      { origin: ORIGIN, 'content-type': 'text/plain' },
      'content-type',
    ],
    [
      'trusted Origin, urlencoded form',
      { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
      'content-type',
    ],
    [
      'trusted Origin, multipart form',
      { origin: ORIGIN, 'content-type': 'multipart/form-data; boundary=x' },
      'content-type',
    ],
    ['trusted Origin, no content type', { origin: ORIGIN }, 'content-type'],
    [
      'trusted Origin, look-alike type',
      { origin: ORIGIN, 'content-type': 'application/jsonx' },
      'content-type',
    ],
    [
      'trusted Origin, json suffix type',
      { origin: ORIGIN, 'content-type': 'application/vnd.api+json' },
      'content-type',
    ],
  ];
  it.each(cases)('%s', (_label, headers, expected) => {
    expect(checkCsrf(headers, TRUSTED)).toBe(expected);
  });
});

describe('the guard in the real app', () => {
  let stub: StubApp;
  let writes = 0;
  beforeAll(async () => {
    stub = await openStubApp({
      mountRoutes: (app) => {
        app.post('/own/write', (_req, res) => {
          writes += 1;
          res.json({ ok: true });
        });
        app.get('/own/read', (_req, res) => {
          res.json({ ok: true });
        });
      },
    });
  });
  afterAll(async () => {
    await stub.close();
  });

  const attacks: [string, Record<string, string | undefined>][] = [
    ['cross-origin Origin', { origin: 'https://evil.example', 'content-type': 'application/json' }],
    [
      'no Origin, cross-site',
      { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
    ],
    ['text/plain', { origin: ORIGIN, 'content-type': 'text/plain' }],
    ['form', { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }],
    ['no headers at all', {}],
  ];

  it.each(attacks)('our route, %s: 403 and nothing written', async (_label, headers) => {
    const before = writes;
    const res = await stub.server.request({
      method: 'POST',
      path: '/own/write',
      headers,
      body: '{}',
    });
    expect(res.status).toBe(403);
    expect(parseJson(res)).toMatchObject({ error: { code: 'csrf_rejected' } });
    expect(writes).toBe(before);
  });

  it.each(attacks)(
    '/api/auth/*, %s: 403 from our guard before the handler',
    async (_label, headers) => {
      const before = stub.handled.length;
      const res = await stub.server.request({
        method: 'POST',
        path: '/api/auth/sign-in/email',
        headers,
        body: '{}',
      });
      expect(res.status).toBe(403);
      expect(parseJson(res)).toMatchObject({ error: { code: 'csrf_rejected' } });
      expect(stub.handled.length).toBe(before);
    },
  );

  it('an empty-body POST still needs the JSON content type (sign-out has no body of its own)', async () => {
    const before = stub.handled.length;
    const refused = await stub.server.request({
      method: 'POST',
      path: '/api/auth/sign-out',
      headers: { origin: ORIGIN },
    });
    expect(refused.status).toBe(403);
    const allowed = await stub.server.request({
      method: 'POST',
      path: '/api/auth/sign-out',
      headers: JSON_HEADERS,
      body: '{}',
    });
    expect(allowed.status).toBe(200);
    expect(stub.handled.length).toBe(before + 1);
  });

  it('same-origin JSON is allowed on our route and on /api/auth/*; safe methods are never guarded', async () => {
    const before = writes;
    const own = await stub.server.request({
      method: 'POST',
      path: '/own/write',
      headers: JSON_HEADERS,
      body: '{}',
    });
    expect(own.status).toBe(200);
    expect(writes).toBe(before + 1);
    const viaFetchMetadata = await stub.server.request({
      method: 'POST',
      path: '/own/write',
      headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(viaFetchMetadata.status).toBe(200);
    expect((await stub.server.request({ path: '/own/read' })).status).toBe(200);
    expect((await stub.server.request({ path: '/api/auth/get-session' })).status).toBe(200);
  });

  it('a preflight receives no Access-Control-* headers anywhere', async () => {
    for (const path of ['/api/auth/sign-in/email', '/own/write', '/nowhere']) {
      const res = await stub.server.request({
        method: 'OPTIONS',
        path,
        headers: {
          origin: 'https://evil.example',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });
      expect(res.status, path).toBe(404);
      expect(
        Object.keys(res.headers).filter((name) => name.startsWith('access-control-')),
        path,
      ).toEqual([]);
    }
  });
});
