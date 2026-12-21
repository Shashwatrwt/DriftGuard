import { createAuthClient } from 'better-auth/client';
import { describe, expect, it } from 'vitest';

import { recordProbe } from '../support/probe-log.js';

/**
 * Open point of M2 spec §5.2 (amendment 2026-12-20): our CSRF guard requires `Content-Type: application/json` on
 * every non-safe request. Does Better Auth's own client send it on `sign-out` and `send-verification-email`, whose
 * payload may be empty? Measured by capturing the request the real client builds; no server is involved.
 */
interface Captured {
  method: string;
  path: string;
  contentType: string | null;
  body: string | null;
}

async function capture(
  run: (client: ReturnType<typeof createAuthClient>) => Promise<unknown>,
): Promise<Captured> {
  let seen: Captured | undefined;
  const client = createAuthClient({
    baseURL: 'http://localhost:3000',
    fetchOptions: {
      customFetchImpl: (input, init) => {
        const request = new Request(input, init);
        seen = {
          method: request.method,
          path: new URL(request.url).pathname,
          contentType: request.headers.get('content-type'),
          body: typeof init?.body === 'string' ? init.body : null,
        };
        return Promise.resolve(
          new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
        );
      },
    },
  });
  await run(client);
  if (seen === undefined) throw new Error('the client made no request');
  return seen;
}

describe('Better Auth client: Content-Type on the POSTs our guard covers', () => {
  it('sign-out (no arguments) sends JSON', async () => {
    const request = await capture((c) => c.signOut());
    expect(request).toMatchObject({ method: 'POST', path: '/api/auth/sign-out' });
    expect(request.contentType).toContain('application/json');
    recordProbe('CLIENT.sign-out', request);
  });

  it('send-verification-email sends JSON', async () => {
    const request = await capture((c) =>
      c.sendVerificationEmail({ email: 'someone@example.test' }),
    );
    expect(request).toMatchObject({ method: 'POST', path: '/api/auth/send-verification-email' });
    expect(request.contentType).toContain('application/json');
    recordProbe('CLIENT.send-verification-email', request);
  });

  it('sign-in and sign-up send JSON', async () => {
    const signIn = await capture((c) =>
      c.signIn.email({ email: 'a@example.test', password: 'x'.repeat(12) }),
    );
    const signUp = await capture((c) =>
      c.signUp.email({ name: 'n', email: 'a@example.test', password: 'x'.repeat(12) }),
    );
    expect(signIn.contentType).toContain('application/json');
    expect(signUp.contentType).toContain('application/json');
    recordProbe('CLIENT.sign-in-sign-up', { signIn, signUp });
  });
});
