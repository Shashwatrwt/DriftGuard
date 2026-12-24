import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { freshId } from '../../../../packages/db/test/harness/owner-url.js';
import { ROUTES } from '../../src/routes/index.js';
import { parseJson } from '../support/http.js';
import type { HttpResult } from '../support/http.js';
import { checkStack } from '../support/route-enumerator.js';
import {
  addressBook,
  cookieHeader,
  openStack,
  registerVerified,
  signIn,
} from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N11 (T13, spec §8): declaration is not enforcement. Every ENUMERATED route (read off the live Express stack, not off
 * the registry) answers 401 to a caller with no session, and to a forged one. M2 has no public route of ours, so the
 * declared public list is empty. Non-GET requests carry a valid Origin and JSON content type, so the 401 comes from
 * authentication and not from the CSRF guard (which would answer 403 first).
 */
const next = addressBook(18);
let stack: Stack;

beforeAll(async () => {
  stack = await openStack();
});
afterAll(async () => {
  await stack.close();
});

function concretePath(path: string): string {
  return path.replace(/:[A-Za-z][A-Za-z0-9]*/g, () => freshId());
}

function call(
  method: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<HttpResult> {
  const from = next();
  if (method === 'GET') return stack.request({ path, headers, from });
  return stack.json(method, path, {}, { from, headers });
}

/** The live routes of ours, read off the Express stack. Never empty: a loop over nothing would pass vacuously. */
function enumerated(): { method: string; path: string }[] {
  const live = checkStack(stack.app, ROUTES)
    .routes.filter((route) => !route.isAuthMount)
    .map(({ method, path }) => ({ method, path }));
  expect(
    live.length,
    'the enumerator found no route: the loops below would assert nothing',
  ).toBeGreaterThanOrEqual(1);
  return live;
}

describe('N11: every enumerated route requires authentication', () => {
  it('vacuity: the enumerator finds exactly the registry routes, and at least one', () => {
    const live = enumerated();
    expect(live.length).toBeGreaterThanOrEqual(1);
    expect(live.map((r) => `${r.method} ${r.path}`)).toEqual(
      ROUTES.map((r) => `${r.method} ${r.path}`),
    );
    expect(checkStack(stack.app, ROUTES).problems).toEqual([]);
  });

  it('declared public routes are exactly the empty list (M2 has none)', () => {
    expect(ROUTES.filter((r) => (r.scope as string) === 'public')).toEqual([]);
  });

  it('no cookie: 401 unauthenticated, with a fixed body', async () => {
    for (const { method, path } of enumerated()) {
      const res = await call(method, concretePath(path));
      expect(res.status, `${method} ${path}`).toBe(401);
      const body = parseJson(res) as { error: { code: string } };
      expect(body.error.code, `${method} ${path}`).toBe('unauthenticated');
    }
  });

  it('a forged session cookie: 401', async () => {
    for (const { method, path } of enumerated()) {
      for (const cookie of [
        'better-auth.session_token=forged.value',
        '__Secure-better-auth.session_token=forged.value',
      ]) {
        const res = await call(method, concretePath(path), { cookie });
        expect(res.status, `${method} ${path} ${cookie.slice(0, 20)}`).toBe(401);
      }
    }
  });

  it('control: a real signed-in user gets 200 from GET /api/me (so the 401s above are about the missing session)', async () => {
    const from = next();
    const user = await registerVerified(stack, from);
    const login = await signIn(stack, from, user.email, user.password);
    expect(login.status).toBe(200);
    const res = await stack.request({
      path: '/api/me',
      headers: { cookie: cookieHeader(login) },
      from,
    });
    expect(res.status).toBe(200);
    const body = parseJson(res) as { user?: { id: unknown; emailVerified: unknown } };
    expect(body.user, 'the response has no user').toBeDefined();
    expect(typeof body.user?.id).toBe('string');
    expect(body.user?.emailVerified).toBe(true);
    expect(Object.keys(body.user ?? {}).sort()).toEqual(['emailVerified', 'id']);
  });
});
