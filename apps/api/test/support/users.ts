import { parseJson } from './http.js';
import type { HttpResult } from './http.js';
import { cookieHeader, registerVerified, signIn } from './stack.js';
import type { Stack } from './stack.js';

/** A signed-in user created through the real flow (sign-up, mailed link, sign-in), from an address of their own. */
export interface TestUser {
  readonly userId: string;
  readonly email: string;
  readonly password: string;
  /** `Cookie` header value of one live session. A throwaway session of a throwaway user; never written to evidence. */
  readonly cookie: string;
  readonly address: string;
}

export async function signedInUser(stack: Stack, address: string): Promise<TestUser> {
  const registered = await registerVerified(stack, address);
  const login = await signIn(stack, address, registered.email, registered.password);
  if (login.status !== 200) throw new Error(`sign-in failed: ${String(login.status)}`);
  const cookie = cookieHeader(login);
  const me = await stack.request({ path: '/api/me', headers: { cookie }, from: address });
  const body = parseJson(me) as { user?: { id?: unknown } };
  if (me.status !== 200 || typeof body.user?.id !== 'string') {
    throw new Error(`GET /api/me failed during user setup: ${String(me.status)}`);
  }
  return {
    userId: body.user.id,
    email: registered.email,
    password: registered.password,
    cookie,
    address,
  };
}

/** `POST /api/orgs` as `user`, from their address unless `from` says otherwise. Sent with `stack.json`, so a 429 is returned, not thrown. */
export function postOrg(
  stack: Stack,
  user: TestUser,
  body: unknown,
  options: { from?: string; cookie?: string } = {},
): Promise<HttpResult> {
  return stack.json('POST', '/api/orgs', body, {
    from: options.from ?? user.address,
    headers: { cookie: options.cookie ?? user.cookie },
  });
}

/** The error body the API must send for `code`, byte for byte (the request id is the response's own header). */
export function exactError(code: string, res: HttpResult): string {
  return JSON.stringify({ error: { code, requestId: res.headers['x-request-id'] } });
}
