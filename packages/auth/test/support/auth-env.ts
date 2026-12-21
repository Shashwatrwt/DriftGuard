import { randomBytes } from 'node:crypto';

import pg from 'pg';

import { createAuth } from '../../src/index.js';
import type { AuthInstance, VerificationEmail } from '../../src/index.js';
import { createTestDatabase } from '../../../db/test/harness/test-db.js';
import type { TestDb } from '../../../db/test/harness/test-db.js';

export { newId, pgError } from '../../../db/test/harness/seed.js';
export { createTestDatabase };
export type { TestDb };

export const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A password that satisfies minPasswordLength 12; the value is a throwaway, not a credential. */
export const TEST_PASSWORD = 'correct horse battery staple';

export interface Statement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

export interface AuthEnv {
  readonly db: TestDb;
  readonly instance: AuthInstance;
  readonly auth: AuthInstance['auth'];
  /** driftguard_owner pool: reads what Better Auth wrote, and the named exceptions (back-dating, triggers). */
  readonly owner: pg.Pool;
  readonly mails: VerificationEmail[];
  /** Better Auth log lines (warn and above, scrubbed). */
  readonly logs: string[];
  /** Every SQL statement the auth pool issued. */
  readonly statements: Statement[];
  close(): Promise<void>;
}

/** One migrated database cloned from the template, and a Better Auth instance on the driftguard_auth role. */
export async function openAuthEnv(): Promise<AuthEnv> {
  const db = await createTestDatabase();
  const mails: VerificationEmail[] = [];
  const logs: string[] = [];
  const statements: Statement[] = [];
  const instance = createAuth({
    databaseUrl: db.authUrl,
    // Generated in process: no secret from any file or environment variable is used by a test.
    secret: randomBytes(32).toString('hex'),
    baseURL: 'http://localhost:3000',
    trustedOrigins: ['http://localhost:3000'],
    production: false,
    sendVerificationEmail: (mail) => {
      mails.push(mail);
    },
    log: (level, message) => {
      logs.push(`${level} ${message}`);
    },
    onStatement: (sql, params) => {
      statements.push({ sql, params });
    },
  });
  const owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  return {
    db,
    instance,
    auth: instance.auth,
    owner,
    mails,
    logs,
    statements,
    async close() {
      await instance.close();
      await owner.end();
      await db.drop();
    },
  };
}

export function uniqueEmail(label = 'user'): string {
  return `${label}-${randomBytes(6).toString('hex')}@example.test`;
}

/** Sign up, verify through the mailed token, and sign in. Returns the Cookie header for the new session. */
export async function signedInUser(
  env: AuthEnv,
  email = uniqueEmail(),
): Promise<{ email: string; cookie: string }> {
  await env.auth.api.signUpEmail({ body: { name: 'Test User', email, password: TEST_PASSWORD } });
  const mail = await waitForMail(env, email);
  await env.auth.api.verifyEmail({ query: { token: mail.token } });
  const response = await env.auth.api.signInEmail({
    body: { email, password: TEST_PASSWORD },
    asResponse: true,
  });
  return { email, cookie: cookieHeaderFrom(response) };
}

/**
 * The newest mail for `email`. Delivery is deliberately not awaited by the request path (spec §5.1), so the
 * sink fills a moment after the response; poll for it instead of assuming an order.
 */
export async function waitForMail(
  env: AuthEnv,
  email: string,
  timeoutMs = 3000,
): Promise<VerificationEmail> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const mail = [...env.mails].reverse().find((m) => m.to === email);
    if (mail !== undefined) return mail;
    if (Date.now() > deadline)
      throw new Error(`no verification mail for ${email} within ${String(timeoutMs)} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** `name=value` pairs of every Set-Cookie on a response, joined as a request Cookie header. */
export function cookieHeaderFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .filter((c) => c !== '')
    .join('; ');
}
