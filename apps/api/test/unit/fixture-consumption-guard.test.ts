import { describe, expect, it } from 'vitest';

import { pathHasFixtureMember, registerFixtureMembers, routeLabelOf } from '../support/actors.js';
import type { Actors } from '../support/actors.js';
import type { HttpResult } from '../support/http.js';
import { perform } from '../support/route-cases.js';
import type { Stack } from '../support/stack.js';

/**
 * Amendment 1: the shared fixture member (an org's viewer actor) must never be consumed by a request that can succeed.
 * Layer 1 is the guard inside `perform()`; these are its negative controls without Docker. Layer 2 (the integrity check
 * of the shared actors) and the end-to-end control are in `integration/shared-actor-integrity.test.ts`.
 */
const SHARED_A = '0190cccc-0000-7000-8000-0000000000a1';
const SHARED_B = '0190cccc-0000-7000-8000-0000000000b2';
const ORG = '0190aaaa-0000-7000-8000-000000000001';
const OTHER_MEMBER = '0190cccc-0000-7000-8000-0000000000c3';

registerFixtureMembers({
  A: { fixtures: { project: 'p', member: SHARED_A } },
  B: { fixtures: { project: 'q', member: SHARED_B } },
} as unknown as Pick<Actors, 'A' | 'B'>);

const answering = (status: number): Stack => {
  const res: HttpResult = { status, headers: {}, setCookie: [], text: '{}' };
  return {
    request: () => Promise.resolve(res),
    json: () => Promise.resolve(res),
  } as unknown as Stack;
};

const consume = (status: number, method = 'PATCH', id = SHARED_A) =>
  perform(
    answering(status),
    { method, path: `/api/orgs/${ORG}/members/${id}`, body: { role: 'member' } },
    undefined,
  );

describe('perform() fails the suite when a write succeeds on a shared fixture member', () => {
  it.each([200, 201, 204, 299])(
    'PATCH answered %i on the shared member: throws, naming the route and no id',
    async (status) => {
      await expect(consume(status)).rejects.toThrow(
        /fixture member consumed: PATCH \/api\/orgs\/:id\/members\/:id answered/,
      );
      await consume(status).catch((error: unknown) => {
        expect(String(error)).not.toContain(SHARED_A);
        expect(String(error)).not.toContain(ORG);
      });
    },
  );

  it.each(['DELETE', 'PATCH', 'POST'])(
    '%s on the other org shared member too, and in upper case',
    async (method) => {
      await expect(consume(200, method, SHARED_B)).rejects.toThrow(/fixture member consumed/);
      await expect(consume(200, method, SHARED_A.toUpperCase())).rejects.toThrow(
        /fixture member consumed/,
      );
    },
  );

  it.each([400, 401, 403, 404, 409, 500, 503])(
    'control: the same request answered %i is fine (it did not consume anything)',
    async (status) => {
      const res = await consume(status);
      expect(res.status).toBe(status);
    },
  );

  it('control: a GET never consumes, and a write on a member that is NOT a shared fixture is not this guard’s business', async () => {
    const get = await perform(
      answering(200),
      { method: 'GET', path: `/api/orgs/${ORG}/members/${SHARED_A}`, body: undefined },
      undefined,
    );
    expect(get.status).toBe(200);
    expect((await consume(200, 'PATCH', OTHER_MEMBER)).status).toBe(200);
  });

  it('the path matcher and the label are what the guard relies on', () => {
    expect(pathHasFixtureMember(`/api/orgs/${ORG}/members/${SHARED_A}`)).toBe(true);
    expect(pathHasFixtureMember(`/api/orgs/${ORG}/members/${OTHER_MEMBER}`)).toBe(false);
    expect(pathHasFixtureMember(`/api/orgs/${ORG}/leave`)).toBe(false);
    expect(routeLabelOf('DELETE', `/api/orgs/${ORG}/members/${SHARED_A}`)).toBe(
      'DELETE /api/orgs/:id/members/:id',
    );
  });
});
