import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { recordProbe } from '../support/probe-log.js';
import {
  openAuthEnv,
  signedInUser,
  TEST_PASSWORD,
  UUID_V7,
  uniqueEmail,
} from '../support/auth-env.js';
import type { AuthEnv } from '../support/auth-env.js';

/**
 * Probe U1 (M2 spec §0, ADR 0015 decision 1, §3.1 amendment 1): ids written by Better Auth are UUIDv7.
 *
 * Requirement: every id column and both `user_id` foreign keys hold a UUID whose version nibble is 7.
 * Sign-up, verification and sign-in write `auth_users`, `auth_accounts` and `auth_sessions`.
 *
 * `auth_verifications` is NOT written by those flows: verification links are signed JWTs (the spec's
 * "sign-up writes all four tables" does not hold for it, see docs/results/m2a2-probes.md). Its id generation is
 * therefore proven through the adapter's own create-verification path, the only way Better Auth writes it.
 */
let env: AuthEnv;
beforeAll(async () => {
  env = await openAuthEnv();
});
afterAll(async () => {
  await env.close();
});

describe('U1: UUIDv7 ids end to end', () => {
  it('sign-up, verify and sign-in write UUIDv7 into auth_users, auth_accounts and auth_sessions', async () => {
    const { email } = await signedInUser(env);

    const user = await env.owner.query<{ id: string }>(
      'SELECT id::text AS id FROM auth_users WHERE email = $1',
      [email],
    );
    const userId = user.rows[0]?.id ?? '';
    const account = await env.owner.query<{ id: string; user_id: string }>(
      'SELECT id::text AS id, user_id::text AS user_id FROM auth_accounts WHERE user_id = $1',
      [userId],
    );
    const session = await env.owner.query<{ id: string; user_id: string }>(
      'SELECT id::text AS id, user_id::text AS user_id FROM auth_sessions WHERE user_id = $1',
      [userId],
    );

    const observed = {
      auth_users: { id: userId },
      auth_accounts: account.rows[0],
      auth_sessions: session.rows[0],
    };
    recordProbe('U1', observed);

    expect(userId).toMatch(UUID_V7);
    expect(account.rowCount).toBe(1);
    expect(account.rows[0]?.id).toMatch(UUID_V7);
    expect(account.rows[0]?.user_id).toBe(userId);
    expect(session.rowCount).toBe(1);
    expect(session.rows[0]?.id).toMatch(UUID_V7);
    expect(session.rows[0]?.user_id).toBe(userId);
  });

  it('auth_verifications: the adapter create-verification path writes a UUIDv7 id', async () => {
    const context = await env.auth.$context;
    const identifier = `probe-${uniqueEmail('verification')}`;
    const created = await context.internalAdapter.createVerificationValue({
      identifier,
      value: 'placeholder-not-a-token',
      expiresAt: new Date(Date.now() + 60_000),
    });
    const row = await env.owner.query<{ id: string }>(
      'SELECT id::text AS id FROM auth_verifications WHERE identifier = $1',
      [identifier],
    );
    recordProbe('U1.verifications', { returnedId: created?.id, storedId: row.rows[0]?.id });
    expect(row.rowCount).toBe(1);
    expect(row.rows[0]?.id).toMatch(UUID_V7);
    expect(created?.id).toBe(row.rows[0]?.id);
  });

  it('the email flows do not write auth_verifications (finding: spec §0 U1 wording)', async () => {
    const before = await env.owner.query<{ n: string }>(
      'SELECT count(*) AS n FROM auth_verifications',
    );
    const email = uniqueEmail('no-verification-row');
    await env.auth.api.signUpEmail({ body: { name: 'N', email, password: TEST_PASSWORD } });
    await env.auth.api.sendVerificationEmail({ body: { email } });
    await env.auth.api
      .signInEmail({ body: { email, password: TEST_PASSWORD } })
      .catch(() => undefined);
    const after = await env.owner.query<{ n: string }>(
      'SELECT count(*) AS n FROM auth_verifications',
    );
    recordProbe('U1.verifications-untouched-by-email-flows', {
      before: before.rows[0]?.n,
      after: after.rows[0]?.n,
    });
    // Recorded as an observation about Better Auth, asserted because M2a-2's U8 narrowing depends on it.
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });
});

describe('adapter table lookup by modelName', () => {
  it('Better Auth found all four tables through the Drizzle schema keys, with no schema warning logged', () => {
    const touched = new Set<string>();
    for (const { sql } of env.statements) {
      for (const match of sql.matchAll(/(?:from|into|update)\s+"(auth_[a-z_]+)"/gi)) {
        touched.add(match[1] ?? '');
      }
    }
    recordProbe('adapter-lookup', {
      tablesInStatements: [...touched].sort(),
      warnOrErrorLogs: env.logs,
    });
    expect([...touched].sort()).toEqual([
      'auth_accounts',
      'auth_sessions',
      'auth_users',
      'auth_verifications',
    ]);
    // The adapter's runtime schema check (`validateSchema`, on by default) reports problems through the logger.
    expect(env.logs).toEqual([]);
  });
});

describe('resolvePrincipal', () => {
  it('returns identity only for a live session, null otherwise', async () => {
    const { cookie } = await signedInUser(env);
    const principal = await env.instance.resolvePrincipal({ cookie });
    expect(principal).not.toBeNull();
    expect(principal?.kind).toBe('user');
    expect(principal?.userId).toMatch(UUID_V7);
    expect(principal?.sessionId).toMatch(UUID_V7);
    expect(principal?.emailVerified).toBe(true);
    expect(principal?.sessionCreatedAt).toBeInstanceOf(Date);
    expect(Object.keys(principal ?? {}).sort()).toEqual([
      'emailVerified',
      'kind',
      'sessionCreatedAt',
      'sessionId',
      'userId',
    ]);

    expect(await env.instance.resolvePrincipal({})).toBeNull();
    expect(
      await env.instance.resolvePrincipal({ cookie: 'better-auth.session_token=forged.value' }),
    ).toBeNull();
  });
});
