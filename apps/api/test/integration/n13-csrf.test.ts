import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseJson } from '../support/http.js';
import { recordProbe } from '../support/probe-log.js';
import {
  addressBook,
  cookieHeader,
  openStack,
  registerVerified,
  signIn,
} from '../support/stack.js';
import type { Registered, Stack } from '../support/stack.js';

/**
 * N13 (spec §8, T8) against the real stack: Better Auth on the driftguard_auth role behind our guard.
 * "No write" is proven by counting rows through the owner role before and after, not by trusting the status.
 */
const next = addressBook(11);
let stack: Stack;
let user: Registered;
let cookie: string;

beforeAll(async () => {
  stack = await openStack();
  user = await registerVerified(stack, next());
  cookie = cookieHeader(await signIn(stack, next(), user.email, user.password));
});
afterAll(async () => {
  await stack.close();
});

const EVIL = 'https://evil.example';

describe('N13: CSRF matrix on a cookie session (a write: sign-out deletes the session)', () => {
  const attacks: [string, Record<string, string | undefined>, string][] = [
    ['cross-origin Origin', { origin: EVIL, 'content-type': 'application/json' }, '{}'],
    [
      'no Origin, Sec-Fetch-Site cross-site',
      { origin: undefined, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
      '{}',
    ],
    ['text/plain', { 'content-type': 'text/plain' }, '{}'],
    ['urlencoded form', { 'content-type': 'application/x-www-form-urlencoded' }, 'a=b'],
  ];

  it.each(attacks)(
    '%s: 403 from our guard, and the session survives',
    async (_label, headers, body) => {
      const sessions = await stack.count('auth_sessions');
      const res = await stack.request({
        method: 'POST',
        path: '/api/auth/sign-out',
        headers: { cookie, ...headers },
        body,
        from: next(),
      });
      expect(res.status).toBe(403);
      expect(parseJson(res)).toMatchObject({ error: { code: 'csrf_rejected' } });
      expect(await stack.count('auth_sessions')).toBe(sessions);
      const still = await stack.request({
        path: '/api/auth/get-session',
        headers: { cookie },
        from: next(),
      });
      expect(still.status).toBe(200);
      expect(still.text).toContain(user.email);
    },
  );

  it('a preflight receives no Access-Control-Allow-* (404, nothing granted)', async () => {
    const res = await stack.request({
      method: 'OPTIONS',
      path: '/api/auth/sign-out',
      headers: {
        origin: EVIL,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
      from: next(),
    });
    expect(res.status).toBe(404);
    expect(Object.keys(res.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
  });

  it('control: the same request, same-origin JSON, is accepted and DOES write (so the 403s above prove something)', async () => {
    const sessions = await stack.count('auth_sessions');
    const res = await stack.json(
      'POST',
      '/api/auth/sign-out',
      {},
      { from: next(), headers: { cookie } },
    );
    expect(res.status).toBe(200);
    expect(await stack.count('auth_sessions')).toBe(sessions - 1);
  });
});

describe('N13: login CSRF (cookie-less cross-site POST), the §5.2 amendment', () => {
  it('cross-site sign-in with no Cookie header is refused 403 by our guard; no session is created', async () => {
    const sessions = await stack.count('auth_sessions');
    const res = await stack.json(
      'POST',
      '/api/auth/sign-in/email',
      { email: user.email, password: user.password }, // valid credentials: without the guard this WOULD sign in
      { from: next(), headers: { origin: EVIL } },
    );
    expect(res.status).toBe(403);
    expect(parseJson(res)).toMatchObject({ error: { code: 'csrf_rejected' } }); // our body, not Better Auth's
    expect(res.setCookie).toEqual([]);
    expect(await stack.count('auth_sessions')).toBe(sessions);
  });

  it.each([
    ['no Origin, Sec-Fetch-Site cross-site', { origin: undefined, 'sec-fetch-site': 'cross-site' }],
    ['no Origin, no Fetch Metadata (header-less client)', { origin: undefined }],
  ])('%s: refused, no session', async (_label, headers) => {
    const sessions = await stack.count('auth_sessions');
    const res = await stack.json(
      'POST',
      '/api/auth/sign-in/email',
      { email: user.email, password: user.password },
      { from: next(), headers },
    );
    expect(res.status).toBe(403);
    expect(res.setCookie).toEqual([]);
    expect(await stack.count('auth_sessions')).toBe(sessions);
  });

  it('control: the same credentials from the trusted origin sign in and create exactly one session', async () => {
    const sessions = await stack.count('auth_sessions');
    const res = await signIn(stack, next(), user.email, user.password);
    expect(res.status).toBe(200);
    expect(res.setCookie.length).toBeGreaterThan(0);
    expect(await stack.count('auth_sessions')).toBe(sessions + 1);
  });

  it('cross-site sign-up with no cookie is refused and creates no user', async () => {
    const users = await stack.count('auth_users');
    const res = await stack.json(
      'POST',
      '/api/auth/sign-up/email',
      { name: 'Eve', email: 'eve@example.test', password: user.password },
      { from: next(), headers: { origin: EVIL } },
    );
    expect(res.status).toBe(403);
    expect(await stack.count('auth_users')).toBe(users);
  });

  it('cross-site cookie-less send-verification-email and sign-out are refused too (Better Auth alone does not check them: Step 0)', async () => {
    const mails = stack.mail.messages.length;
    const resend = await stack.json(
      'POST',
      '/api/auth/send-verification-email',
      { email: user.email },
      { from: next(), headers: { origin: EVIL } },
    );
    const out = await stack.json(
      'POST',
      '/api/auth/sign-out',
      {},
      { from: next(), headers: { origin: EVIL } },
    );
    expect(resend.status).toBe(403);
    expect(out.status).toBe(403);
    expect(stack.mail.messages.length).toBe(mails);
    recordProbe('N13.login-csrf', {
      signInStatus: 403,
      signUpStatus: 403,
      resendStatus: 403,
      signOutStatus: 403,
    });
  });
});
