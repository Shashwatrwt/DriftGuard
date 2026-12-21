import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  addressBook,
  cookieHeader,
  openStack,
  registerVerified,
  sessionSetCookie,
  signIn,
} from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N19 (T9, spec §8): across sign-up, verify, sign-in, failed sign-in, get-session and sign-out, no log line contains
 * the password, the session cookie, the verification token, a `dgt_` token or the submitted e-mail address. The
 * secrets are also pushed through the places a careless handler would leak them: a query string, headers, a path,
 * a malformed JSON body and an exception message. Pino's output and Better Auth's logger are both in the capture.
 */
const next = addressBook(17);
const hex = randomBytes(6).toString('hex');
const SENTINEL = {
  emailLocal: `sentinel-mail-${hex}`,
  password: `Sentinel-Pass-${hex}-xyz`,
  wrongPassword: `Wrong-Pass-${hex}-abc`,
  dgt: `dgt_Sentinel${hex}Token0`,
} as const;
const EMAIL = `${SENTINEL.emailLocal}@example.test`;

let stack: Stack;
let cookieValue = '';
let verifyToken = '';

beforeAll(async () => {
  stack = await openStack({
    mountRoutes: (app) => {
      app.post('/leak', (_req, res) => {
        res.json({ ok: true });
      });
      app.get('/throw', () => {
        throw new Error(`failure for ${EMAIL} with ${SENTINEL.password} and ${SENTINEL.dgt}`);
      });
    },
  });

  const registered = await registerVerified(stack, next(), EMAIL, SENTINEL.password);
  verifyToken = registered.verifyToken;

  await signIn(stack, next(), EMAIL, SENTINEL.wrongPassword); // failed sign-in
  const login = await signIn(stack, next(), EMAIL, SENTINEL.password);
  cookieValue = (sessionSetCookie(login) ?? '').split(';')[0]?.split('=').slice(1).join('=') ?? '';
  const cookie = cookieHeader(login);

  // the secrets in places they must never be logged from
  await stack.request({
    path: `/api/auth/get-session?token=${SENTINEL.dgt}&email=${EMAIL}&password=${SENTINEL.password}`,
    headers: { cookie, authorization: `Bearer ${SENTINEL.dgt}`, 'x-extra': EMAIL },
    from: next(),
  });
  await stack.request({ path: `/nope/${EMAIL}/${SENTINEL.dgt}`, from: next() });
  await stack.request({
    method: 'POST',
    path: '/leak',
    headers: { origin: stack.origin, 'content-type': 'application/json' },
    body: `{"password":"${SENTINEL.password}","email":"${EMAIL}", "broken`,
    from: next(),
  });
  await stack.request({ path: '/throw', from: next() });
  await stack.json('POST', '/api/auth/sign-out', {}, { from: next(), headers: { cookie } });
});
afterAll(async () => {
  await stack.close();
});

const all = (): string => stack.logs.lines.join('\n');

describe('N19: nothing secret in any log line', () => {
  it('the capture is not vacuous: request lines, auth events and Better Auth lines are all there', () => {
    const records = stack.logs.records();
    expect(records.length).toBeGreaterThan(10);
    const events = records
      .filter((r) => typeof r.event === 'string')
      .map((r) => `${String(r.event)} ${String(r.status)}`);
    for (const expected of [
      'auth.sign_up 200',
      'auth.verify_email 302',
      'auth.sign_in 401',
      'auth.sign_in 200',
      'auth.get_session 200',
      'auth.sign_out 200',
    ]) {
      expect(events, expected).toContain(expected);
    }
    expect(records.some((r) => r.component === 'better-auth')).toBe(true); // Better Auth's logger is routed through Pino
    expect(records.some((r) => r.msg === 'unhandled error')).toBe(true); // the /throw route
    expect(records.some((r) => r.msg === 'rejected request')).toBe(true); // the malformed body
  });

  it('the password, the wrong password and the dgt_ token appear nowhere', () => {
    for (const secret of [SENTINEL.password, SENTINEL.wrongPassword, SENTINEL.dgt, 'dgt_']) {
      expect(all(), secret).not.toContain(secret);
    }
  });

  it('the e-mail address (full and local part) appears nowhere', () => {
    expect(all()).not.toContain(EMAIL);
    expect(all()).not.toContain(SENTINEL.emailLocal);
  });

  it('the session cookie (value, decoded value, token part) appears nowhere', () => {
    const decoded = decodeURIComponent(cookieValue);
    expect(cookieValue.length).toBeGreaterThan(20);
    for (const secret of [cookieValue, decoded, decoded.split('.')[0] ?? '', 'session_token=']) {
      expect(secret).not.toBe('');
      expect(all(), secret).not.toContain(secret);
    }
  });

  it('the verification token (a signed JWT) appears nowhere', () => {
    expect(verifyToken.startsWith('eyJ')).toBe(true);
    expect(all()).not.toContain(verifyToken);
    expect(all()).not.toContain(verifyToken.split('.')[1] ?? '');
    expect(all()).not.toContain('eyJ');
  });

  it('no error-level line comes from a normal auth flow (also shows the narrowed grants of migration 0007 suffice)', () => {
    const bad = stack.logs
      .records()
      .filter((r) => Number(r.level) >= 50)
      .filter(
        (r) =>
          r.component === 'better-auth' ||
          (typeof r.path === 'string' && r.path.startsWith('/api/auth')),
      );
    expect(bad).toEqual([]);
    expect(all()).not.toMatch(/42501|permission denied/i);
  });

  it('control: redaction really works. A secret logged on purpose through the app logger comes out censored', () => {
    const before = stack.logs.lines.length;
    stack.logger.info(
      {
        cookie: cookieValue,
        req: { headers: { authorization: `Bearer ${SENTINEL.dgt}` } },
        password: SENTINEL.password,
      },
      `control for ${EMAIL} ${SENTINEL.dgt}`,
    );
    const line = stack.logs.lines.slice(before).join('\n');
    expect(line).toContain('[Redacted]');
    for (const secret of [cookieValue, SENTINEL.dgt, SENTINEL.password, EMAIL])
      expect(line).not.toContain(secret);
  });
});
