import { randomBytes } from 'node:crypto';

import * as authSchema from '@driftguard/db/auth-schema';
import { betterAuth } from 'better-auth';
import type { BetterAuthOptions } from 'better-auth';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildAuthOptions } from '../../src/options.js';
import { recordProbe } from '../support/probe-log.js';
import { createTestDatabase, TEST_PASSWORD, uniqueEmail } from '../support/auth-env.js';
import type { TestDb } from '../support/auth-env.js';

/**
 * Probe U3 (M2 spec §0, §7): which database hooks fire for the login-relevant flows, and are they finished when the
 * response is returned? The answer decides whether login events can be emitted from a hook (they could then carry a
 * userId) or only from the Express wrapper. A throwaway instance is built from the SHIPPING options plus hooks; each
 * "after" hook sleeps 100 ms before it records completion, so "finished before the response" is observable.
 */
interface Seen {
  hook: string;
  phase: 'started' | 'finished';
  t: number;
}

let db: TestDb;
let pool: pg.Pool;
let auth: ReturnType<typeof buildHooked>;
let verificationMails: { token: string; to: string }[];
const seen: Seen[] = [];
const t0 = Date.now();

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function buildHooked(options: BetterAuthOptions) {
  return betterAuth({
    ...options,
    databaseHooks: {
      user: { create: hook('user.create'), update: hook('user.update') },
      session: { create: hook('session.create'), update: hook('session.update') },
      account: { create: hook('account.create'), update: hook('account.update') },
      verification: { create: hook('verification.create'), update: hook('verification.update') },
    },
  });
}

function hook(name: string): { after: () => Promise<void> } {
  return {
    after: async () => {
      seen.push({ hook: name, phase: 'started', t: Date.now() - t0 });
      await sleep(100);
      seen.push({ hook: name, phase: 'finished', t: Date.now() - t0 });
    },
  };
}

beforeAll(async () => {
  db = await createTestDatabase();
  pool = new pg.Pool({ connectionString: db.authUrl, max: 5 });
  verificationMails = [];
  const options = buildAuthOptions(
    {
      databaseUrl: db.authUrl,
      secret: randomBytes(32).toString('hex'),
      baseURL: 'http://localhost:3000',
      trustedOrigins: ['http://localhost:3000'],
      production: false,
      sendVerificationEmail: (mail) => {
        verificationMails.push({ token: mail.token, to: mail.to });
      },
    },
    drizzle(pool, { schema: authSchema }),
  );
  auth = buildHooked(options);
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

/** Hooks that were started and finished, in order, between two marks of `seen`. */
const slice = (from: number): string[] => seen.slice(from).map((s) => `${s.hook}:${s.phase}`);

async function waitForMail(email: string): Promise<string> {
  for (let i = 0; i < 100; i += 1) {
    const mail = [...verificationMails].reverse().find((m) => m.to === email);
    if (mail !== undefined) return mail.token;
    await sleep(20);
  }
  throw new Error('no mail');
}

describe('U3: database hooks on the login flows', () => {
  it('records which hooks fire per flow, and whether the "after" hook has finished when the response returns', async () => {
    const email = uniqueEmail('u3');
    const observed: Record<
      string,
      { fired: string[]; finishedBeforeResponse: string[]; response: number }
    > = {};

    async function flow(name: string, run: () => Promise<Response>): Promise<void> {
      const from = seen.length;
      const res = await run();
      const atResponse = slice(from);
      await sleep(300); // let slow hooks finish, to see what ran at all
      const all = slice(from);
      observed[name] = {
        fired: [...new Set(all.map((x) => x.split(':')[0] ?? ''))],
        finishedBeforeResponse: atResponse
          .filter((x) => x.endsWith(':finished'))
          .map((x) => x.split(':')[0] ?? ''),
        response: res.status,
      };
    }

    await flow('sign-up', () =>
      auth.api.signUpEmail({
        body: { name: 'U3', email, password: TEST_PASSWORD },
        asResponse: true,
      }),
    );
    const token = await waitForMail(email);
    await flow('verify-email', () => auth.api.verifyEmail({ query: { token }, asResponse: true }));
    let cookie = '';
    await flow('sign-in', async () => {
      const res = await auth.api.signInEmail({
        body: { email, password: TEST_PASSWORD },
        asResponse: true,
      });
      cookie = res.headers
        .getSetCookie()
        .map((c) => c.split(';')[0] ?? '')
        .join('; ');
      return res;
    });
    await flow('sign-in-wrong-password', () =>
      auth.api
        .signInEmail({ body: { email, password: 'wrong password 123' }, asResponse: true })
        .catch((e: unknown) => {
          const status = (e as { statusCode?: number }).statusCode ?? 0;
          return new Response(null, { status });
        }),
    );
    await flow('get-session', () =>
      auth.api.getSession({ headers: new Headers({ cookie }), asResponse: true }),
    );
    await flow('sign-out', () =>
      auth.api.signOut({ headers: new Headers({ cookie }), asResponse: true }),
    );

    recordProbe('U3.database-hooks', observed);

    // Requirements the observation supports (what the design may rely on):
    expect(observed['sign-up']?.fired).toContain('user.create'); // a sign-up is visible to a hook
    expect(observed['sign-in']?.fired).toContain('session.create'); // a successful sign-in is visible to a hook
    expect(observed['sign-in-wrong-password']?.fired).toEqual([]); // a FAILED sign-in touches no table: no hook can see it
    // The probe can fail: it also records timing; 'finished before response' is data, not a design assumption.
    expect(observed['sign-in']).toBeDefined();
  });
});
