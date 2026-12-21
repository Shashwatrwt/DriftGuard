import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseJson } from '../support/http.js';
import { JSON_HEADERS, openStubApp } from '../support/stub-app.js';
import type { StubApp } from '../support/stub-app.js';

const SENTINEL = 'LEAK-SENTINEL-4f9c2a';

let stub: StubApp;
beforeAll(async () => {
  stub = await openStubApp({
    mountRoutes: (app) => {
      app.get('/boom', () => {
        throw new Error(`secret detail ${SENTINEL} at /srv/app/db.ts:12`);
      });
      app.get('/reject', () => Promise.reject(new Error(`async ${SENTINEL}`)));
      app.post('/echo', (req, res) => {
        res.json({ ok: true, keys: Object.keys(req.body as Record<string, unknown>) });
      });
    },
  });
});
afterAll(async () => {
  await stub.close();
});

function accessControlHeaders(headers: Record<string, unknown>): string[] {
  return Object.keys(headers).filter((name) => name.startsWith('access-control-'));
}

describe('error handler: no stack or message leaks', () => {
  it.each(['/boom', '/reject'])('%s: fixed body, no message, no stack, no path', async (path) => {
    const res = await stub.server.request({ path });
    expect(res.status).toBe(500);
    const body = parseJson(res);
    expect(Object.keys((body as { error: object }).error).sort()).toEqual(['code', 'requestId']);
    expect(body).toMatchObject({ error: { code: 'internal_error' } });
    expect(res.text).not.toContain(SENTINEL);
    expect(res.text).not.toContain('secret detail');
    expect(res.text).not.toMatch(/\bat\s+\S+\s+\(|\.ts:\d+|node_modules/);
    expect(stub.logs.lines.join('\n')).not.toContain(SENTINEL);
  });

  it('logs the error name and status for a 500, never the message', async () => {
    await stub.server.request({ path: '/boom' });
    const line = stub.logs.records().findLast((r) => r.msg === 'unhandled error');
    expect(line).toMatchObject({ errName: 'Error', status: 500 });
    expect(JSON.stringify(line)).not.toContain('secret detail');
    expect(JSON.stringify(line)).not.toContain('stack');
  });

  it('a malformed JSON body gets a fixed 400 and its fragment (which may be a password) is not logged', async () => {
    const res = await stub.server.request({
      method: 'POST',
      path: '/echo',
      headers: JSON_HEADERS,
      body: '{"password":"hunter2-SENTINEL-PASSWORD", "oops',
    });
    expect(res.status).toBe(400);
    expect(parseJson(res)).toMatchObject({ error: { code: 'bad_request' } });
    expect(res.text).not.toContain('SENTINEL');
    expect(stub.logs.lines.join('\n')).not.toContain('SENTINEL');
    expect(stub.logs.records().findLast((r) => r.msg === 'rejected request')).toMatchObject({
      errName: 'SyntaxError',
      errCode: 'entity.parse.failed',
      status: 400,
    });
  });

  it('an oversized body gets a fixed 413', async () => {
    const res = await stub.server.request({
      method: 'POST',
      path: '/echo',
      headers: JSON_HEADERS,
      body: JSON.stringify({ pad: 'x'.repeat(200_000) }),
    });
    expect(res.status).toBe(413);
    expect(parseJson(res)).toMatchObject({ error: { code: 'payload_too_large' } });
  });

  it('unknown routes get the same 404 body shape', async () => {
    const res = await stub.server.request({ path: '/nope' });
    expect(res.status).toBe(404);
    expect(parseJson(res)).toMatchObject({ error: { code: 'not_found' } });
  });
});

describe('request id', () => {
  it('is always server-generated: an inbound x-request-id is ignored, in the header and in the log', async () => {
    const res = await stub.server.request({
      path: '/nope',
      headers: { 'x-request-id': 'forged-id-123' },
    });
    const id = res.headers['x-request-id'];
    expect(typeof id).toBe('string');
    expect(id).not.toBe('forged-id-123');
    expect((parseJson(res) as { error: { requestId: string } }).error.requestId).toBe(id);
    expect(stub.logs.lines.join('\n')).not.toContain('forged-id-123');
    expect(stub.logs.records().findLast((r) => r.path === '/nope')).toMatchObject({ reqId: id });
  });

  it('differs between requests', async () => {
    const a = await stub.server.request({ path: '/nope' });
    const b = await stub.server.request({ path: '/nope' });
    expect(a.headers['x-request-id']).not.toBe(b.headers['x-request-id']);
  });
});

describe('headers', () => {
  it('no Access-Control-* header on any kind of response, and no x-powered-by', async () => {
    const responses = [
      await stub.server.request({ path: '/nope', headers: { origin: 'https://evil.example' } }),
      await stub.server.request({ path: '/boom', headers: { origin: 'https://evil.example' } }),
      await stub.server.request({
        method: 'POST',
        path: '/echo',
        headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
        body: '{}',
      }),
      await stub.server.request({
        method: 'POST',
        path: '/api/auth/sign-in/email',
        headers: JSON_HEADERS,
        body: '{}',
      }),
      await stub.server.request({
        path: '/api/auth/get-session',
        headers: { origin: 'https://evil.example' },
      }),
    ];
    for (const res of responses) {
      expect(accessControlHeaders(res.headers)).toEqual([]);
      expect(res.headers['x-powered-by']).toBeUndefined();
    }
  });
});

describe('request logger', () => {
  it('logs method, path without the query string, status and request id: no body, no query, no header values', async () => {
    await stub.server.request({
      method: 'POST',
      path: '/echo?token=QUERY-SENTINEL-9z',
      headers: {
        ...JSON_HEADERS,
        cookie: 'session=COOKIE-SENTINEL-1',
        authorization: 'Bearer AUTH-SENTINEL-2',
      },
      body: JSON.stringify({ password: 'BODY-SENTINEL-3' }),
    });
    const line = stub.logs.records().findLast((r) => r.msg === 'request' && r.path === '/echo');
    expect(line).toMatchObject({ method: 'POST', path: '/echo', status: 200 });
    expect(Object.keys(line ?? {}).sort()).toEqual(
      [
        'durationMs',
        'ip',
        'level',
        'method',
        'msg',
        'path',
        'reqId',
        'service',
        'status',
        'time',
      ].sort(),
    );
    const everything = stub.logs.lines.join('\n');
    for (const sentinel of ['QUERY-SENTINEL', 'COOKIE-SENTINEL', 'AUTH-SENTINEL', 'BODY-SENTINEL'])
      expect(everything).not.toContain(sentinel);
  });

  it('names an event for the six auth endpoints from (method, path) and the status', async () => {
    await stub.server.request({
      method: 'POST',
      path: '/api/auth/sign-in/email',
      headers: JSON_HEADERS,
      body: '{}',
    });
    await stub.server.request({ path: '/api/auth/get-session' });
    const events = stub.logs
      .records()
      .filter((r) => typeof r.event === 'string')
      .map((r) => `${String(r.event)} ${String(r.status)}`);
    expect(events).toContain('auth.sign_in 200');
    expect(events).toContain('auth.get_session 200');
  });
});
