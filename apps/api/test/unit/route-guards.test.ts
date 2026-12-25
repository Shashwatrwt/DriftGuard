import type { Principal } from '@driftguard/core';
import { ConflictError } from '@driftguard/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ApiDatabase } from '../../src/http/define-route.js';
import { orgCreate } from '../../src/routes/org-create.js';
import type { HttpResult } from '../support/http.js';
import { JSON_HEADERS, openStubApp } from '../support/stub-app.js';
import type { StubApp } from '../support/stub-app.js';

/**
 * The guards in front of `POST /api/orgs`, with a fake database and an INJECTED clock (Docker-free), so every claim
 * about order and charging is observable: authenticate -> verified email -> limiter (charged before any parsing or
 * database work) -> strict parse -> handler. The real-stack twins are n08 and n16-org.
 */
const W = 3_600_000;

const principalOf = (userId: string, emailVerified = true): Principal => ({
  kind: 'user',
  userId,
  sessionId: `session-${userId}`,
  emailVerified,
  sessionCreatedAt: new Date('2026-12-01T00:00:00Z'),
});

interface State {
  clock: number;
  principals: Map<string, Principal>;
  created: string[];
  conflictOn: Set<string>;
}
const state: State = { clock: 0, principals: new Map(), created: [], conflictOn: new Set() };

const db: ApiDatabase = {
  withMember: () => Promise.reject(new Error('not expected')),
  createOrgWithOwner: (userId, input) => {
    state.created.push(`${userId}:${input.slug}`);
    if (state.conflictOn.has(input.slug)) {
      return Promise.reject(new ConflictError('duplicate', 'orgs_slug_unique'));
    }
    return Promise.resolve({ orgId: '0190aaaa-0000-7000-8000-0000000000aa', membershipId: 'm' });
  },
};

let stub: StubApp;
// A fresh app per test: the limiter lives in the app (one per route per app), so no test inherits another's counts.
beforeEach(async () => {
  stub = await openStubApp({
    db,
    routes: [orgCreate],
    now: () => state.clock,
    resolvePrincipal: (headers) => {
      const who = headers['x-test-user'];
      return Promise.resolve(typeof who === 'string' ? (state.principals.get(who) ?? null) : null);
    },
  });
  state.clock = 0;
  state.principals = new Map([
    ['alice', principalOf('alice')],
    ['bob', principalOf('bob')],
    ['carol', principalOf('carol', false)],
  ]);
  state.created = [];
  state.conflictOn = new Set();
});
afterEach(async () => {
  await stub.close();
});

let counter = 0;
const fresh = (): { slug: string; name: string } => {
  counter += 1;
  return { slug: `org-${String(counter)}`, name: 'An org' };
};

function post(
  user: string | undefined,
  body: unknown = fresh(),
  from?: string,
): Promise<HttpResult> {
  return stub.server.request({
    method: 'POST',
    path: '/api/orgs',
    headers: { ...JSON_HEADERS, ...(user === undefined ? {} : { 'x-test-user': user }) },
    body: JSON.stringify(body),
    ...(from === undefined ? {} : { from }),
  });
}

const exact = (code: string, res: HttpResult): string =>
  JSON.stringify({ error: { code, requestId: res.headers['x-request-id'] } });

describe('verified email comes first and is never charged', () => {
  it('an unverified caller gets 403 email_unverified, byte-exact, and nothing runs', async () => {
    const res = await post('carol');
    expect(res.status).toBe(403);
    expect(res.text).toBe(exact('email_unverified', res));
    expect(state.created).toEqual([]);
  });

  it('unverified with an INVALID body is still 403 (verification precedes parsing)', async () => {
    const res = await post('carol', { id: 'x' });
    expect(res.status).toBe(403);
    expect(res.text).toBe(exact('email_unverified', res));
  });

  it('unverified attempts are not charged: six of them, then the full quota of five is still there', async () => {
    for (let i = 0; i < 6; i += 1) expect((await post('carol')).status).toBe(403);
    state.principals.set('carol', principalOf('carol', true));
    for (let i = 0; i < 5; i += 1)
      expect((await post('carol')).status, `create ${String(i)}`).toBe(201);
    expect((await post('carol')).status).toBe(429);
  });

  it('no session: 401 and never charged (no user id to charge)', async () => {
    for (let i = 0; i < 6; i += 1) expect((await post(undefined)).status).toBe(401);
    for (let i = 0; i < 5; i += 1) expect((await post('alice')).status).toBe(201);
  });
});

describe('the limiter: 5 per user per rolling hour', () => {
  it('the 6th attempt is 429 with Retry-After 3600 and a byte-exact rate_limited body; nothing is created', async () => {
    for (let i = 0; i < 5; i += 1) expect((await post('alice')).status).toBe(201);
    const res = await post('alice');
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('3600');
    expect(res.text).toBe(exact('rate_limited', res));
    expect(state.created).toHaveLength(5);
  });

  it('window boundary through the real app: 429 with Retry-After 1 one ms before, 201 at the instant the oldest leaves', async () => {
    for (let i = 0; i < 5; i += 1) await post('alice');
    state.clock = W - 1;
    const early = await post('alice');
    expect(early.status).toBe(429);
    expect(early.headers['retry-after']).toBe('1');
    state.clock = W;
    expect((await post('alice')).status).toBe(201);
  });

  it('a 429 is not recorded: hammering during the window does not delay the reset', async () => {
    for (let i = 0; i < 5; i += 1) await post('alice');
    for (let t = 1000; t < W; t += 600_000) {
      state.clock = t;
      expect((await post('alice')).status).toBe(429);
    }
    state.clock = W;
    for (let i = 0; i < 5; i += 1)
      expect((await post('alice')).status, `slot ${String(i)}`).toBe(201);
  });

  it('a 400 counts: five invalid bodies, then a valid one is 429', async () => {
    for (let i = 0; i < 5; i += 1) expect((await post('alice', { id: 'x' })).status).toBe(400);
    expect((await post('alice')).status).toBe(429);
    expect(state.created).toEqual([]);
  });

  it('a 409 counts (the slug oracle is limited): five conflicts, then a unique slug is 429', async () => {
    state.conflictOn.add('taken');
    for (let i = 0; i < 5; i += 1) {
      expect((await post('alice', { slug: 'taken', name: 'x' })).status).toBe(409);
    }
    expect((await post('alice')).status).toBe(429);
    expect(state.created).toHaveLength(5);
  });

  it('limiter before parsing: an exhausted user sending an invalid body gets 429, not 400', async () => {
    for (let i = 0; i < 5; i += 1) await post('alice');
    expect((await post('alice', { id: 'x' })).status).toBe(429);
  });

  it('the key is the user id: another user is independent, and the same user from another address is still limited', async () => {
    for (let i = 0; i < 5; i += 1) await post('alice');
    expect((await post('alice')).status).toBe(429);
    expect((await post('alice', fresh(), '127.0.0.2')).status, 'same user, another address').toBe(
      429,
    );
    expect((await post('bob')).status, 'another user, same address').toBe(201);
  });
});

describe('409: only slug_taken', () => {
  it('an orgs_slug_unique conflict is 409 with the byte-exact slug_taken body', async () => {
    state.conflictOn.add('taken');
    const res = await post('alice', { slug: 'taken', name: 'Whatever' });
    expect(res.status).toBe(409);
    expect(res.text).toBe(exact('slug_taken', res));
    expect(res.headers.location).toBeUndefined();
  });
});
