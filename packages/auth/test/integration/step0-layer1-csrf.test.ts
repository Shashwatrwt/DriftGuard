import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CLIENT_IP_HEADER } from '../../src/index.js';
import { recordProbe } from '../support/probe-log.js';
import { openAuthEnv, TEST_PASSWORD, uniqueEmail } from '../support/auth-env.js';
import type { AuthEnv } from '../support/auth-env.js';

/**
 * Step 0 of M2a-3 (M2 spec §5.2, layer 1): what does Better Auth's OWN origin / Fetch Metadata check do with a
 * cookie-less cross-site POST, when our Express guard is bypassed (the raw `auth.handler` is called)?
 *
 * The spec says layer 1 "runs only when the request carries a Cookie header". Source at 1.7.31
 * (`origin-check.mjs`, `formCsrfMiddleware` on sign-in and sign-up) suggests it also validates when there is no
 * cookie but an Origin, Referer or Sec-Fetch-* header is present. This file records the measured status codes;
 * the only assertions are the controls that make the observation non-vacuous.
 */
let env: AuthEnv;
beforeAll(async () => {
  env = await openAuthEnv();
});
afterAll(async () => {
  await env.close();
});

const BASE = 'http://localhost:3000/api/auth';

// The limiter is on and keyed by address. Every request gets its own address through the header the API
// would set, so a 429 can never stand in for an origin-check result.
let nextHost = 1;
function freshIp(): string {
  nextHost += 1;
  return `10.${String(Math.floor(nextHost / 250))}.${String(nextHost % 250)}.9`;
}

async function post(
  path: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<{ status: number; setCookie: boolean }> {
  const res = await env.auth.handler(
    new Request(`${BASE}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [CLIENT_IP_HEADER]: freshIp(),
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, setCookie: res.headers.getSetCookie().length > 0 };
}

const CROSS = { origin: 'https://evil.example' };
const bodies: Record<string, unknown> = {
  '/sign-in/email': { email: 'nobody@example.test', password: TEST_PASSWORD },
  '/sign-up/email': { name: 'X', email: uniqueEmail('step0'), password: TEST_PASSWORD },
  '/sign-out': {},
  '/send-verification-email': { email: 'nobody@example.test' },
};

describe('Step 0: Better Auth layer 1 without a Cookie header (our guard bypassed)', () => {
  it('records statuses for cross-site and header-less POSTs, no cookie', async () => {
    const variants: Record<string, Record<string, string>> = {
      'cross-site Origin': CROSS,
      'cross-site Referer': { referer: 'https://evil.example/page' },
      'Sec-Fetch-Site cross-site + mode cors (no Origin)': {
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'cors',
      },
      'Sec-Fetch-Site cross-site + mode navigate (no Origin)': {
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'navigate',
      },
      'trusted Origin (control)': { origin: 'http://localhost:3000' },
      'no Origin, no Referer, no Sec-Fetch (curl-like)': {},
    };
    const observed: Record<string, Record<string, number>> = {};
    for (const [label, headers] of Object.entries(variants)) {
      observed[label] = {};
      for (const [path, body] of Object.entries(bodies)) {
        // sign-up needs a fresh address each time so a created account cannot change a later status
        const b =
          path === '/sign-up/email' ? { ...(body as object), email: uniqueEmail('step0') } : body;
        const r = await post(path, headers, b);
        observed[label][path] = r.status;
      }
    }
    recordProbe('STEP0.layer1-no-cookie', observed);

    // Controls: a trusted origin is never refused by the origin check (it may fail for other reasons), and the
    // table is not empty.
    for (const status of Object.values(observed['trusted Origin (control)'] ?? {})) {
      expect(status).not.toBe(403);
    }
    expect(Object.keys(observed).length).toBe(Object.keys(variants).length);
  });

  it('records the same with a Cookie header present (layer 1 as the spec describes it)', async () => {
    const observed: Record<string, number> = {};
    for (const [path, body] of Object.entries(bodies)) {
      const b =
        path === '/sign-up/email' ? { ...(body as object), email: uniqueEmail('step0') } : body;
      const r = await post(path, { ...CROSS, cookie: 'x=y' }, b);
      observed[path] = r.status;
    }
    recordProbe('STEP0.layer1-with-cookie-cross-origin', observed);
    for (const status of Object.values(observed)) expect(status).toBe(403);
  });
});
