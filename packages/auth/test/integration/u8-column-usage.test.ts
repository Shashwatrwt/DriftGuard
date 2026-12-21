import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import snapshot from '../../../db/test/fixtures/privilege-matrix-m2.json' with { type: 'json' };

import { recordProbe } from '../support/probe-log.js';
import { tableUsage } from '../support/statements.js';
import {
  cookieHeaderFrom,
  openAuthEnv,
  signedInUser,
  TEST_PASSWORD,
  uniqueEmail,
  waitForMail,
} from '../support/auth-env.js';
import type { AuthEnv } from '../support/auth-env.js';

/**
 * Probe U8 (M2 spec §0): which columns Better Auth really writes, so driftguard_auth can be narrowed to
 * column-level grants (§3.2 "exact column lists are fixed in M2a").
 *
 * Method: a Drizzle logger on the auth pool records every statement while ALL SIX exposed endpoints run
 * their paths (success and failure branches, including the sliding session refresh and the clean-up of an
 * expired session). The SQL is parsed per table. Nothing is read from Better Auth's source here.
 *
 * Requirement asserted: the flows succeed as driftguard_auth (the pool IS that role), so whatever grants exist
 * cover what was written; and the set of observed writes is non-empty for the three tables the flows write.
 */
interface GrantRow {
  tableLevel: string[];
  updateColumns: string[];
}

let env: AuthEnv;
let observed: ReturnType<typeof tableUsage> = {};
beforeAll(async () => {
  env = await openAuthEnv();
});
afterAll(async () => {
  await env.close();
});

async function exerciseSixEndpoints(): Promise<void> {
  const { auth } = env;

  // sign-up/email: new address, then the same address again (enumeration-safe duplicate branch)
  const email = uniqueEmail('u8');
  await auth.api.signUpEmail({ body: { name: 'U8', email, password: TEST_PASSWORD } });
  await auth.api.signUpEmail({ body: { name: 'U8', email, password: TEST_PASSWORD } });

  // send-verification-email: unknown address, known unverified address
  await auth.api.sendVerificationEmail({ body: { email: uniqueEmail('nobody') } });
  await auth.api.sendVerificationEmail({ body: { email } });

  // sign-in/email: wrong password, unknown address, correct password but unverified (403)
  await auth.api
    .signInEmail({ body: { email, password: 'not the password at all' } })
    .catch(() => undefined);
  await auth.api
    .signInEmail({ body: { email: uniqueEmail('ghost'), password: TEST_PASSWORD } })
    .catch(() => undefined);
  await auth.api.signInEmail({ body: { email, password: TEST_PASSWORD } }).catch(() => undefined);

  // verify-email: first use, then again on an already verified address
  const mail = await waitForMail(env, email);
  await auth.api.verifyEmail({ query: { token: mail.token } });
  await auth.api.verifyEmail({ query: { token: mail.token } });

  // sign-in/email: success (creates the session), with and without rememberMe
  const signedIn = await auth.api.signInEmail({
    body: { email, password: TEST_PASSWORD },
    asResponse: true,
  });
  const cookie = cookieHeaderFrom(signedIn);
  await auth.api.signInEmail({ body: { email, password: TEST_PASSWORD, rememberMe: false } });

  // get-session: fresh, then as a session that is 2 days old (expiresIn 7 d, updateAge 1 d) to force the sliding
  // refresh. A first attempt that only back-dated updated_at produced no UPDATE: the refresh is decided from
  // expires_at, so both columns are moved the way two days of real time would have moved them.
  await auth.api.getSession({ headers: new Headers({ cookie }) });
  await env.owner.query(
    `UPDATE auth_sessions SET updated_at = now() - interval '2 days', expires_at = now() + interval '5 days'
     WHERE user_id = (SELECT id FROM auth_users WHERE email = $1)`,
    [email],
  );
  await auth.api.getSession({ headers: new Headers({ cookie }) });

  // get-session on an expired session (clean-up path), then sign-out
  const second = await signedInUser(env);
  await env.owner.query(
    `UPDATE auth_sessions SET expires_at = now() - interval '1 hour'
     WHERE user_id = (SELECT id FROM auth_users WHERE email = $1)`,
    [second.email],
  );
  await auth.api.getSession({ headers: new Headers({ cookie: second.cookie }) });
  await auth.api.signOut({ headers: new Headers({ cookie }) });
}

describe('U8: columns Better Auth writes through the six exposed endpoints', () => {
  it('records per-table usage while every path runs, and every statement succeeds as driftguard_auth', async () => {
    env.statements.length = 0;
    await exerciseSixEndpoints();
    const usage = tableUsage(env.statements);
    observed = usage;
    recordProbe('U8', usage);

    for (const table of ['auth_users', 'auth_accounts', 'auth_sessions']) {
      expect(usage[table]?.insertColumns.length, `${table} was inserted into`).toBeGreaterThan(0);
    }
    expect(usage.auth_users?.updateColumns.length).toBeGreaterThan(0);
    expect(usage.auth_sessions?.updateColumns.length).toBeGreaterThan(0);
    expect(usage.auth_sessions?.deletes).toBeGreaterThan(0);
    expect(env.logs.filter((l) => l.startsWith('error'))).toEqual([]);
  });

  it('every observed write lies inside the committed privilege snapshot of driftguard_auth (spec §3.2)', () => {
    expect(Object.keys(observed).length, 'the first test recorded usage').toBeGreaterThan(0);
    const grants: Record<string, GrantRow> = snapshot.driftguard_auth;
    for (const [table, use] of Object.entries(observed)) {
      const grant = grants[table];
      expect(grant, `${table} has a snapshot row`).toBeDefined();
      if (grant === undefined) continue;
      if (use.insertColumns.length > 0)
        expect(grant.tableLevel, `${table} INSERT`).toContain('INSERT');
      if (use.deletes > 0) expect(grant.tableLevel, `${table} DELETE`).toContain('DELETE');
      if (use.selects > 0) expect(grant.tableLevel, `${table} SELECT`).toContain('SELECT');
      for (const column of use.updateColumns) {
        const covered = grant.tableLevel.includes('UPDATE') || grant.updateColumns.includes(column);
        expect(covered, `${table}.${column} UPDATE is granted`).toBe(true);
      }
    }
  });

  it('records the statements of the adapter-only verification path (not reached by the six endpoints)', async () => {
    env.statements.length = 0;
    const context = await env.auth.$context;
    const identifier = `u8-${uniqueEmail('verification')}`;
    await context.internalAdapter.createVerificationValue({
      identifier,
      value: 'placeholder-not-a-token',
      expiresAt: new Date(Date.now() + 60_000),
    });
    await context.internalAdapter.findVerificationValue(identifier);
    await context.internalAdapter.deleteVerificationByIdentifier(identifier);
    recordProbe('U8.verifications-adapter-path', tableUsage(env.statements).auth_verifications);
    expect(tableUsage(env.statements).auth_verifications?.insertColumns.length).toBeGreaterThan(0);
  });
});
