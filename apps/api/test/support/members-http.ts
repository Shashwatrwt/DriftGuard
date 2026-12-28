import { parseJson } from './http.js';
import type { HttpResult } from './http.js';
import type { Stack } from './stack.js';

/** What a test needs to send a request as somebody: a cookie and the loopback address that owns their limiter buckets. */
export interface Caller {
  readonly cookie: string;
  readonly address: string;
}

const as = (caller: Caller) => ({ from: caller.address, headers: { cookie: caller.cookie } });

export const listMembers = (stack: Stack, caller: Caller, orgId: string): Promise<HttpResult> =>
  stack.request({
    path: `/api/orgs/${orgId}/members`,
    headers: { cookie: caller.cookie },
    from: caller.address,
  });

export const patchRole = (
  stack: Stack,
  caller: Caller,
  orgId: string,
  userId: string,
  role: string,
): Promise<HttpResult> =>
  stack.json('PATCH', `/api/orgs/${orgId}/members/${userId}`, { role }, as(caller));

export const removeMember = (
  stack: Stack,
  caller: Caller,
  orgId: string,
  userId: string,
): Promise<HttpResult> =>
  stack.json('DELETE', `/api/orgs/${orgId}/members/${userId}`, {}, as(caller));

export const leaveOrg = (stack: Stack, caller: Caller, orgId: string): Promise<HttpResult> =>
  stack.json('POST', `/api/orgs/${orgId}/leave`, {}, as(caller));

export const errorCodeOf = (res: HttpResult): string | undefined =>
  (parseJson(res) as { error?: { code?: string } } | undefined)?.error?.code;

/** Status and error code together: `403 reauth_required`, `200 -`. The two 403s differ only in the code. */
export const outcomeOf = (res: HttpResult): string =>
  `${String(res.status)} ${errorCodeOf(res) ?? '-'}`;
