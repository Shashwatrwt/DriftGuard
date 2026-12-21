import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { recordProbe } from '../support/probe-log.js';
import { newId, openAuthEnv, pgError, TEST_PASSWORD, waitForMail } from '../support/auth-env.js';
import type { AuthEnv } from '../support/auth-env.js';

/**
 * Email case-sensitivity (ADR 0015 "not established"): sign up as `A@x`, sign in as `a@x`, and what
 * `auth_users_email_unique` does about case variants.
 *
 * Requirement (identity must be one-to-one with an address, whatever the capitalisation the user types): two
 * sign-ups that differ only in case produce ONE user, and that user signs in with either spelling. What the
 * database constraint does on its own, without Better Auth in front of it, is recorded, not assumed.
 */
let env: AuthEnv;
beforeAll(async () => {
  env = await openAuthEnv();
});
afterAll(async () => {
  await env.close();
});

describe('email case', () => {
  const mixed = `Mixed.Case-${Date.now().toString(36)}@Example.Test`;
  const lower = mixed.toLowerCase();

  it('sign-up stores one lower-cased row; a second sign-up that differs only in case creates none', async () => {
    await env.auth.api.signUpEmail({
      body: { name: 'Case', email: mixed, password: TEST_PASSWORD },
    });
    await env.auth.api.signUpEmail({
      body: { name: 'Case', email: lower, password: TEST_PASSWORD },
    });
    const rows = await env.owner.query<{ email: string }>(
      'SELECT email FROM auth_users WHERE lower(email) = $1',
      [lower],
    );
    recordProbe('email-case.signup', {
      submittedFirst: mixed,
      submittedSecond: lower,
      storedRows: rows.rows,
    });
    expect(rows.rows).toEqual([{ email: lower }]);
  });

  it('after verification the user signs in with the mixed-case, the lower-case and the upper-case spelling', async () => {
    const mail = await waitForMail(env, lower);
    await env.auth.api.verifyEmail({ query: { token: mail.token } });
    const outcomes: Record<string, number> = {};
    for (const spelling of [mixed, lower, mixed.toUpperCase()]) {
      const response = await env.auth.api.signInEmail({
        body: { email: spelling, password: TEST_PASSWORD },
        asResponse: true,
      });
      outcomes[spelling] = response.status;
    }
    recordProbe('email-case.signin', outcomes);
    expect(Object.values(outcomes)).toEqual([200, 200, 200]);
  });

  it('records what auth_users_email_unique does with a case variant inserted behind Better Auth', async () => {
    const variant = lower.replace('mixed.case', 'MIXED.case');
    const error = await pgError(() =>
      env.owner.query('INSERT INTO auth_users (id, name, email) VALUES ($1, $2, $3)', [
        newId(),
        'Variant',
        variant,
      ]),
    );
    const outcome = error === null ? 'inserted' : error.code;
    recordProbe('email-case.db-constraint', {
      variant,
      outcome,
      constraint: error?.constraint ?? null,
    });
    // Not a requirement of the spec: the constraint is a plain unique on the text column. Either outcome is
    // recorded; 'inserted' means only Better Auth's lower-casing keeps addresses unique.
    expect(['inserted', '23505']).toContain(outcome);
  });
});
