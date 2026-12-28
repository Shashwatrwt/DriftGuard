import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ROUTES } from '../../src/routes/index.js';
import {
  CSRF_VARIANTS,
  REFUSED_VARIANTS,
  crossSiteViolations,
  csrfTargets,
  expectedRowCount,
} from '../support/csrf-cases.js';
import type { CsrfContext, CsrfRun } from '../support/csrf-cases.js';
import { recordProbe } from '../support/probe-log.js';
import { snapshot } from '../support/route-cases.js';
import { addressBook, cookieHeader, openStack, signIn, uniqueEmail } from '../support/stack.js';
import type { Stack } from '../support/stack.js';
import { exactError, postOrg, signedInUser } from '../support/users.js';
import type { TestUser } from '../support/users.js';

/**
 * The generated CSRF suite on the real stack (T8, N13, spec §5.2; ADR 0017 M2b-2b-3b). A cross-site request to ANY
 * non-GET route of ours or any non-GET Better Auth endpoint we expose is refused 403 with the fixed envelope BEFORE
 * authentication (so 403, not 401), writes nothing (owner-role snapshot of every tenant and identity table) and is never
 * charged by the limiter. Bodies parse, so the result does not depend on the parser/guard order (P-B4 records that).
 */
const next = addressBook(27);
let stack: Stack;
let verified: TestUser;
let unverifiedEmail: string;
let ctx: CsrfContext;
let run: CsrfRun;

const slugOf = (): string => `csrf-${randomBytes(6).toString('hex')}`;
const fresh = (): { slug: string; name: string } => ({ slug: slugOf(), name: 'Csrf suite org' });

beforeAll(async () => {
  stack = await openStack();
  verified = await signedInUser(stack, next());
  unverifiedEmail = uniqueEmail('unverified');
  const signUp = await stack.json(
    'POST',
    '/api/auth/sign-up/email',
    { name: 'Unverified', email: unverifiedEmail, password: verified.password },
    { from: next() },
  );
  if (signUp.status !== 200) throw new Error(`unverified sign-up failed: ${String(signUp.status)}`);
  await stack.mail.waitFor(unverifiedEmail); // the sign-up mail has landed; later counts are stable
  ctx = {
    email: verified.email,
    password: verified.password,
    unverifiedEmail,
    cookie: verified.cookie,
  };
  run = { nextAddress: next, trustedOrigin: stack.origin, ctx };
});
afterAll(async () => {
  await stack.close();
});

describe('every cross-site request is refused and writes nothing', () => {
  it('is not vacuous: the targets include POST /api/orgs and the four auth POSTs, and every row is sent', async () => {
    const targets = csrfTargets(ROUTES);
    expect(targets.map((t) => t.label)).toContain('POST /api/orgs');
    expect(targets.filter((t) => t.source === 'auth')).toHaveLength(4);
    expect(REFUSED_VARIANTS.length).toBeGreaterThanOrEqual(13);
    let sent = 0;
    const violations = await crossSiteViolations(
      (spec) => {
        sent += 1;
        return stack.request(spec);
      },
      targets,
      run,
    );
    expect(sent).toBe(expectedRowCount(targets));
    expect(violations).toEqual([]);
  });

  it('403 with the exact fixed envelope on every row, and the owner-role snapshot of every table is byte-identical afterwards', async () => {
    const targets = csrfTargets(ROUTES);
    const before = await snapshot(stack);
    const mails = stack.mail.messages.length;
    const violations = await crossSiteViolations((spec) => stack.request(spec), targets, run);
    expect(violations).toEqual([]);
    expect(await snapshot(stack)).toEqual(before); // no user, session, account, verification, org, membership or audit row
    expect(stack.mail.messages.length).toBe(mails); // and no verification mail
    // the verified user's session survived every cross-site sign-out
    const still = await stack.request({
      path: '/api/me',
      headers: { cookie: verified.cookie },
      from: next(),
    });
    expect(still.status).toBe(200);
  });
});

describe('403 comes BEFORE authentication', () => {
  it('a cross-site POST /api/orgs with no session is 403; the same request from the trusted origin is 401', async () => {
    const body = fresh();
    const attack = await stack.json('POST', '/api/orgs', body, {
      from: next(),
      headers: { origin: 'https://evil.example' },
    });
    expect(attack.status).toBe(403);
    expect(attack.text).toBe(exactError('csrf_rejected', attack));
    const control = await stack.json('POST', '/api/orgs', body, { from: next() });
    expect(control.status).toBe(401);
    expect(control.text).toBe(exactError('unauthenticated', control));
  });

  it('observation, not asserted (spec silent): a trusted Origin with Sec-Fetch-Site cross-site is not refused by the guard', async () => {
    const observe = CSRF_VARIANTS.find((v) => v.kind === 'observe');
    const res = await stack.request({
      method: 'POST',
      path: '/api/orgs',
      headers: observe?.headers(stack.origin) ?? {},
      body: JSON.stringify(fresh()),
      from: next(),
    });
    recordProbe('N13.observe-trusted-origin-cross-site', { status: res.status, anonymous: true });
    expect(typeof res.status).toBe('number');
  });
});

describe('a cross-site request is never charged by the limiter', () => {
  it('eight cross-site POST /api/orgs with a valid session and body (more than the limit of five), then the user still gets 5 creations', async () => {
    const user = await signedInUser(stack, next());
    const orgs = await stack.count('orgs');
    for (const [i, variant] of REFUSED_VARIANTS.slice(0, 8).entries()) {
      const res = await stack.request({
        method: 'POST',
        path: '/api/orgs',
        headers: { cookie: user.cookie, ...variant.headers(stack.origin) },
        body: JSON.stringify(fresh()),
        from: user.address,
      });
      expect(res.status, `cross-site attempt ${String(i + 1)} (${variant.id})`).toBe(403);
    }
    expect(await stack.count('orgs')).toBe(orgs);
    for (let i = 0; i < 5; i += 1) {
      expect((await postOrg(stack, user, fresh())).status, `creation ${String(i + 1)}`).toBe(201);
    }
    // exactly five were left: the sixth is refused by the limiter (so the eight above spent nothing)
    expect((await postOrg(stack, user, fresh())).status).toBe(429);
    expect(await stack.count('orgs')).toBe(orgs + 5);
  });
});

describe('a same-origin request passes the guard', () => {
  it('Sec-Fetch-Site same-origin without an Origin reaches authentication (401 with no session)', async () => {
    const res = await stack.json('POST', '/api/orgs', fresh(), {
      from: next(),
      headers: { origin: undefined, 'sec-fetch-site': 'same-origin' },
    });
    expect(res.status).toBe(401);
  });

  it('every exposed auth POST from the trusted origin is not refused by the guard (and does its job)', async () => {
    const address = next();
    const signedUp = await stack.json(
      'POST',
      '/api/auth/sign-up/email',
      { name: 'Same Origin', email: uniqueEmail('same-origin'), password: ctx.password },
      { from: address },
    );
    expect(signedUp.status).toBe(200);
    const login = await signIn(stack, next(), ctx.email, ctx.password);
    expect(login.status).toBe(200);
    const resend = await stack.json(
      'POST',
      '/api/auth/send-verification-email',
      { email: ctx.unverifiedEmail },
      { from: next() },
    );
    expect(resend.text).not.toContain('csrf_rejected');
    const out = await stack.json(
      'POST',
      '/api/auth/sign-out',
      {},
      { from: next(), headers: { cookie: cookieHeader(login) } },
    );
    expect(out.status).toBe(200);
    recordProbe('N13.same-origin-auth', {
      signUp: signedUp.status,
      signIn: login.status,
      sendVerification: resend.status,
      signOut: out.status,
    });
  });
});
