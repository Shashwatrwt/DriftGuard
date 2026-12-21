import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  addressBook,
  openStack,
  registerVerified,
  sessionSetCookie,
  signIn,
} from '../support/stack.js';
import type { Registered, Stack } from '../support/stack.js';

/** N14 (T7): a pre-set session cookie cannot become the session; every sign-in mints a new token. */
const next = addressBook(12);
let stack: Stack;
let user: Registered;

beforeAll(async () => {
  stack = await openStack();
  user = await registerVerified(stack, next());
});
afterAll(async () => {
  await stack.close();
});

const valueOf = (setCookie: string | undefined): string =>
  (setCookie ?? '').split(';')[0]?.split('=').slice(1).join('=') ?? '';

describe('N14: session fixation', () => {
  it('a forged session cookie sent with sign-in is replaced, and the forged value is not accepted as a session', async () => {
    const forged = 'forgedtokenvalue0123456789abcdef.forgedsignature';
    const res = await stack.json(
      'POST',
      '/api/auth/sign-in/email',
      { email: user.email, password: user.password },
      { from: next(), headers: { cookie: `better-auth.session_token=${forged}` } },
    );
    expect(res.status).toBe(200);
    const fresh = valueOf(sessionSetCookie(res));
    expect(fresh).not.toBe('');
    expect(fresh).not.toBe(forged);
    expect(decodeURIComponent(fresh)).not.toContain('forgedtokenvalue');

    const withForged = await stack.request({
      path: '/api/auth/get-session',
      headers: { cookie: `better-auth.session_token=${forged}` },
      from: next(),
    });
    expect(withForged.text).toBe('null');
    const withFresh = await stack.request({
      path: '/api/auth/get-session',
      headers: { cookie: `better-auth.session_token=${fresh}` },
      from: next(),
    });
    expect(withFresh.text).toContain(user.email);
  });

  it('every sign-in returns a different token', async () => {
    const a = valueOf(sessionSetCookie(await signIn(stack, next(), user.email, user.password)));
    const b = valueOf(sessionSetCookie(await signIn(stack, next(), user.email, user.password)));
    expect(a).not.toBe('');
    expect(a).not.toBe(b);
  });

  it('there is no client-chosen token field: a token in the sign-in body is not used', async () => {
    const chosen = 'client-chosen-token-0123456789abcdef0123';
    const res = await stack.json(
      'POST',
      '/api/auth/sign-in/email',
      { email: user.email, password: user.password, token: chosen, sessionToken: chosen },
      { from: next() },
    );
    expect(decodeURIComponent(valueOf(sessionSetCookie(res)))).not.toContain(chosen);
    expect(res.text).not.toContain(chosen);
  });
});
