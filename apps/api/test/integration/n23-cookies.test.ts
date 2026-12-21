import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  addressBook,
  openStack,
  registerVerified,
  sessionSetCookie,
  signIn,
} from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/** N23 (T6): session cookie attributes, in development-style and in production-style configuration. */
const next = addressBook(15);
const stacks: Stack[] = [];
afterAll(async () => {
  for (const stack of stacks) await stack.close();
});

async function sessionCookie(options: { production: boolean }): Promise<string> {
  const stack = await openStack(options);
  stacks.push(stack);
  const from = next();
  const user = await registerVerified(stack, from);
  const res = await signIn(stack, from, user.email, user.password);
  expect(res.status).toBe(200);
  const cookie = sessionSetCookie(res);
  expect(cookie).toBeDefined();
  return cookie ?? '';
}

function attributes(setCookie: string): string[] {
  return setCookie
    .split(';')
    .slice(1)
    .map((part) => part.trim().toLowerCase());
}

describe('N23: cookie attributes', () => {
  it('development configuration: HttpOnly, SameSite=Lax, Path=/, host-only, no Secure, no __Secure- prefix', async () => {
    const cookie = await sessionCookie({ production: false });
    const attrs = attributes(cookie);
    expect(cookie.startsWith('better-auth.session_token=')).toBe(true);
    expect(attrs).toContain('httponly');
    expect(attrs).toContain('samesite=lax');
    expect(attrs).toContain('path=/');
    expect(attrs.some((a) => a.startsWith('domain'))).toBe(false);
    expect(attrs).not.toContain('secure');
    expect(attrs.some((a) => a.startsWith('max-age='))).toBe(true);
  });

  it('production configuration: Secure, __Secure- prefix, HttpOnly, SameSite=Lax, Path=/, host-only', async () => {
    const cookie = await sessionCookie({ production: true });
    const attrs = attributes(cookie);
    expect(cookie.startsWith('__Secure-better-auth.session_token=')).toBe(true);
    expect(attrs).toContain('secure');
    expect(attrs).toContain('httponly');
    expect(attrs).toContain('samesite=lax');
    expect(attrs).toContain('path=/');
    expect(attrs.some((a) => a.startsWith('domain'))).toBe(false);
  });

  it('production configuration with NODE_ENV=production in the process: the same attributes (Better Auth also reads NODE_ENV)', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const cookie = await sessionCookie({ production: true });
      const attrs = attributes(cookie);
      expect(cookie.startsWith('__Secure-better-auth.session_token=')).toBe(true);
      expect(attrs).toEqual(
        expect.arrayContaining(['secure', 'httponly', 'samesite=lax', 'path=/']),
      );
      expect(attrs.some((a) => a.startsWith('domain'))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
