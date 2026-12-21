import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { recordProbe } from '../support/probe-log.js';
import { openAuthEnv, TEST_PASSWORD, uniqueEmail } from '../support/auth-env.js';
import type { AuthEnv } from '../support/auth-env.js';

/**
 * Sign-up atomicity (adapter option `transaction: true`, approved answer to question 3): when the credential
 * account cannot be written, no user row may remain, and the address must stay free for a retry.
 *
 * The failure is injected by the owner role in this test database only: a BEFORE INSERT trigger on
 * auth_accounts that raises. Without it the test would prove nothing, so the first assertion is that sign-up
 * really failed.
 */
let env: AuthEnv;
beforeAll(async () => {
  env = await openAuthEnv();
});
afterAll(async () => {
  await env.close();
});

describe('sign-up atomicity', () => {
  it('a failure writing the account leaves no user row, and the address can sign up afterwards', async () => {
    const email = uniqueEmail('atomic');
    await env.owner.query(`
      CREATE FUNCTION fail_account_insert() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'injected failure writing auth_accounts'; END $$`);
    await env.owner.query(
      `CREATE TRIGGER fail_account_insert BEFORE INSERT ON auth_accounts
       FOR EACH ROW EXECUTE FUNCTION fail_account_insert()`,
    );

    let failed = false;
    try {
      await env.auth.api.signUpEmail({ body: { name: 'Atomic', email, password: TEST_PASSWORD } });
    } catch {
      failed = true;
    }
    const users = await env.owner.query('SELECT 1 FROM auth_users WHERE email = $1', [email]);
    const accounts = await env.owner.query('SELECT 1 FROM auth_accounts');
    recordProbe('signup-atomicity.failure', {
      signUpFailed: failed,
      userRowsAfterFailure: users.rowCount,
      accountRows: accounts.rowCount,
    });
    expect(
      failed,
      'the injected failure must make sign-up fail (otherwise the test proves nothing)',
    ).toBe(true);
    expect(users.rowCount, 'no orphaned user').toBe(0);

    await env.owner.query('DROP TRIGGER fail_account_insert ON auth_accounts');
    await env.auth.api.signUpEmail({ body: { name: 'Atomic', email, password: TEST_PASSWORD } });
    const retried = await env.owner.query(
      `SELECT (SELECT count(*) FROM auth_users WHERE email = $1) AS users,
              (SELECT count(*) FROM auth_accounts a JOIN auth_users u ON u.id = a.user_id WHERE u.email = $1) AS accounts`,
      [email],
    );
    recordProbe('signup-atomicity.retry', retried.rows[0]);
    expect(retried.rows[0]).toEqual({ users: '1', accounts: '1' });
  });
});
