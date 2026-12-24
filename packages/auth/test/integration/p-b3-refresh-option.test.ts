import { randomBytes } from 'node:crypto';

import * as authSchema from '@driftguard/db/auth-schema';
import { betterAuth } from 'better-auth';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildAuthOptions } from '../../src/options.js';
import { createTestDatabase, TEST_PASSWORD, uniqueEmail } from '../support/auth-env.js';
import type { TestDb } from '../support/auth-env.js';
import { recordProbe } from '../support/probe-log.js';

/**
 * Probe P-B3, part 2 (spec I5, amendment A4): is there a way to make `getSession` read-only? Better Auth 1.7.31's
 * `getSession` source names three: the per-call query `disableRefresh`, the option `session.disableSessionRefresh`,
 * and `session.deferSessionRefresh` on a GET. This measures the first two on a session aged past `updateAge`, next to a
 * default instance (the control: it must slide, or the aging is wrong). Two throwaway instances share one secret, one
 * pool and one database, so one cookie is valid for both. `deferSessionRefresh` is NOT measured: it changes what POST
 * means and returns `needsRefresh` to the caller, so it is not a drop-in for `resolvePrincipal`.
 */
const FIVE_DAYS = 5 * 24 * 3600;
let db: TestDb;
let pool: pg.Pool;
let owner: pg.Pool;
let normal: ReturnType<typeof betterAuth>;
let noRefresh: ReturnType<typeof betterAuth>;
let cookie: string;
let userId: string;
const mails: { to: string; token: string }[] = [];

beforeAll(async () => {
  db = await createTestDatabase();
  pool = new pg.Pool({ connectionString: db.authUrl, max: 5 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  const options = buildAuthOptions(
    {
      databaseUrl: db.authUrl,
      secret: randomBytes(32).toString('hex'),
      baseURL: 'http://localhost:3000',
      trustedOrigins: ['http://localhost:3000'],
      production: false,
      sendVerificationEmail: (mail) => {
        mails.push({ to: mail.to, token: mail.token });
      },
    },
    drizzle(pool, { schema: authSchema }),
  );
  normal = betterAuth(options);
  // The cast only unifies two instances whose option types differ by one literal; the probe calls the same API on both.
  noRefresh = betterAuth({
    ...options,
    session: { ...options.session, disableSessionRefresh: true },
  }) as unknown as typeof normal;

  const email = uniqueEmail('pb3');
  await normal.api.signUpEmail({ body: { name: 'PB3', email, password: TEST_PASSWORD } });
  for (let i = 0; i < 100 && !mails.some((m) => m.to === email); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const token = mails.find((m) => m.to === email)?.token;
  if (token === undefined) throw new Error('no verification mail');
  await normal.api.verifyEmail({ query: { token } });
  const login = await normal.api.signInEmail({
    body: { email, password: TEST_PASSWORD },
    asResponse: true,
  });
  cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .join('; ');
  const row = await owner.query<{ id: string }>('SELECT id FROM auth_users WHERE email = $1', [
    email,
  ]);
  userId = row.rows[0]?.id ?? '';
});
afterAll(async () => {
  await owner.end();
  await pool.end();
  await db.drop();
});

async function row(): Promise<string> {
  const res = await owner.query<{ s: string }>(
    `SELECT expires_at::text || '|' || updated_at::text AS s FROM auth_sessions WHERE user_id = $1`,
    [userId],
  );
  return res.rows[0]?.s ?? '';
}
async function age(): Promise<void> {
  await owner.query(
    'UPDATE auth_sessions SET expires_at = now() + make_interval(secs => $2) WHERE user_id = $1',
    [userId, FIVE_DAYS],
  );
}
const headers = (): Headers => new Headers({ cookie });

describe('P-B3 part 2: which switch makes getSession read-only?', () => {
  it('measures the default instance, the per-call query and the option on an aged session', async () => {
    await age();
    const agedRow = await row();
    await normal.api.getSession({ headers: headers() });
    const defaultSlid = (await row()) !== agedRow;

    await age();
    const agedAgain = await row();
    const withQuery = await normal.api.getSession({
      headers: headers(),
      query: { disableRefresh: true },
    });
    const querySlid = (await row()) !== agedAgain;

    await age();
    const agedThird = await row();
    const withOption = await noRefresh.api.getSession({ headers: headers() });
    const optionSlid = (await row()) !== agedThird;

    recordProbe('P-B3.refresh-switches', {
      defaultSlid,
      perCallQueryDisableRefreshSlid: querySlid,
      perCallQueryStillAuthenticates: withQuery !== null,
      optionDisableSessionRefreshSlid: optionSlid,
      optionStillAuthenticates: withOption !== null,
    });
    expect(
      defaultSlid,
      'the control did not slide: the aged session does not trigger a refresh',
    ).toBe(true);
    expect(withQuery, 'the per-call query made the session invalid').not.toBeNull();
    expect(withOption, 'the option made the session invalid').not.toBeNull();
    // Guard for a Better Auth upgrade: `resolvePrincipal` relies on the per-call switch (ADR 0017 item 19).
    expect(querySlid, 'the per-call disableRefresh no longer stops the slide').toBe(false);
    expect(optionSlid, 'the disableSessionRefresh option no longer stops the slide').toBe(false);
  });
});
