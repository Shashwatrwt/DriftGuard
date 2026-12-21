import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { HttpResult } from '../support/http.js';
import { recordProbe } from '../support/probe-log.js';
import {
  addressBook,
  openStack,
  registerVerified,
  signIn,
  TEST_PASSWORD,
  uniqueEmail,
} from '../support/stack.js';
import type { Registered, Stack } from '../support/stack.js';

/**
 * N15 and probe U2 (spec §0, T10) against the real handler: can a caller tell an existing address from an unknown
 * one? Status and body are compared; timing is recorded as data for the results document and never asserted.
 */
const next = addressBook(13);
let stack: Stack;
let verified: Registered;
let unverified: { email: string; password: string };

beforeAll(async () => {
  stack = await openStack();
  verified = await registerVerified(stack, next());
  const email = uniqueEmail('unverified');
  const res = await stack.json(
    'POST',
    '/api/auth/sign-up/email',
    { name: 'U', email, password: TEST_PASSWORD },
    { from: next() },
  );
  expect(res.status).toBe(200);
  unverified = { email, password: TEST_PASSWORD };
});
afterAll(async () => {
  await stack.close();
});

/** Keys and value types, not values: ids and timestamps differ by nature. */
function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.length === 0 ? [] : [shape(value[0])];
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, shape((value as Record<string, unknown>)[key])]),
    );
  }
  return value === null ? 'null' : typeof value;
}

const parse = (res: HttpResult): unknown => JSON.parse(res.text) as unknown;

async function timed(run: () => Promise<HttpResult>): Promise<{ res: HttpResult; ms: number }> {
  const started = performance.now();
  const res = await run();
  return { res, ms: Math.round(performance.now() - started) };
}

describe('N15 / U2: sign-in', () => {
  it('unknown email, wrong password (verified) and wrong password (unverified) look identical', async () => {
    const unknown = await timed(() =>
      signIn(stack, next(), uniqueEmail('nobody'), 'a wrong password 1'),
    );
    const wrongVerified = await timed(() =>
      signIn(stack, next(), verified.email, 'a wrong password 2'),
    );
    const wrongUnverified = await timed(() =>
      signIn(stack, next(), unverified.email, 'a wrong password 3'),
    );
    expect(unknown.res.status).toBe(401);
    for (const other of [wrongVerified, wrongUnverified]) {
      expect(other.res.status).toBe(unknown.res.status);
      expect(other.res.text).toBe(unknown.res.text);
    }
    recordProbe('U2.sign-in-wrong-credentials', {
      unknown: { status: unknown.res.status, body: parse(unknown.res), ms: unknown.ms },
      wrongPasswordVerified: {
        status: wrongVerified.res.status,
        body: parse(wrongVerified.res),
        ms: wrongVerified.ms,
      },
      wrongPasswordUnverified: {
        status: wrongUnverified.res.status,
        body: parse(wrongUnverified.res),
        ms: wrongUnverified.ms,
      },
    });
  });

  it('the verification check comes AFTER the password check: only the correct password reveals "unverified"', async () => {
    const correctUnverified = await timed(() =>
      signIn(stack, next(), unverified.email, unverified.password),
    );
    const correctVerified = await timed(() =>
      signIn(stack, next(), verified.email, verified.password),
    );
    expect(correctUnverified.res.status).toBe(403);
    expect(correctVerified.res.status).toBe(200);
    recordProbe('U2.sign-in-correct-password', {
      unverified: {
        status: correctUnverified.res.status,
        body: parse(correctUnverified.res),
        ms: correctUnverified.ms,
      },
      verified: { status: correctVerified.res.status, ms: correctVerified.ms },
    });
  });
});

describe('N15 / U2: sign-up', () => {
  it('an existing and a new address get the same status and body shape, and no session cookie', async () => {
    const fresh = await timed(() =>
      stack.json(
        'POST',
        '/api/auth/sign-up/email',
        { name: 'N', email: uniqueEmail('new'), password: TEST_PASSWORD },
        { from: next() },
      ),
    );
    const existing = await timed(() =>
      stack.json(
        'POST',
        '/api/auth/sign-up/email',
        { name: 'N', email: verified.email, password: TEST_PASSWORD },
        { from: next() },
      ),
    );
    expect(existing.res.status).toBe(fresh.res.status);
    expect(shape(parse(existing.res))).toEqual(shape(parse(fresh.res)));
    expect(existing.res.setCookie).toEqual([]);
    expect(fresh.res.setCookie).toEqual([]);
    recordProbe('U2.sign-up', {
      new: { status: fresh.res.status, shape: shape(parse(fresh.res)), ms: fresh.ms },
      existing: { status: existing.res.status, shape: shape(parse(existing.res)), ms: existing.ms },
    });
  });

  it('creating the existing address again does not create a second row', async () => {
    const before = await stack.count('auth_users');
    await stack.json(
      'POST',
      '/api/auth/sign-up/email',
      { name: 'N', email: verified.email, password: TEST_PASSWORD },
      { from: next() },
    );
    expect(await stack.count('auth_users')).toBe(before);
  });
});

describe('N15 / U2: send-verification-email', () => {
  it('unknown, unverified and verified addresses get the same status and body', async () => {
    const unknown = await timed(() =>
      stack.json(
        'POST',
        '/api/auth/send-verification-email',
        { email: uniqueEmail('ghost') },
        { from: next() },
      ),
    );
    const pending = await timed(() =>
      stack.json(
        'POST',
        '/api/auth/send-verification-email',
        { email: unverified.email },
        { from: next() },
      ),
    );
    const done = await timed(() =>
      stack.json(
        'POST',
        '/api/auth/send-verification-email',
        { email: verified.email },
        { from: next() },
      ),
    );
    expect(unknown.res.status).toBe(200);
    for (const other of [pending, done]) {
      expect(other.res.status).toBe(unknown.res.status);
      expect(other.res.text).toBe(unknown.res.text);
    }
    recordProbe('U2.send-verification-email', {
      unknown: { status: unknown.res.status, body: parse(unknown.res), ms: unknown.ms },
      unverified: { status: pending.res.status, body: parse(pending.res), ms: pending.ms },
      verified: { status: done.res.status, body: parse(done.res), ms: done.ms },
    });
  });
});
