import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  freshId,
  orgCreationRowsByUrl,
  setEmailVerifiedByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import { parseJson } from '../support/http.js';
import { sameResponse, snapshot } from '../support/route-cases.js';
import { addressBook, openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';
import { exactError, postOrg, signedInUser } from '../support/users.js';

/**
 * N08 over HTTP (T5, spec §8, §3.4 layer 1; ADR 0016): `POST /api/orgs` cannot be aimed at an existing org, a success
 * writes exactly one org, one owner membership and two audit events, a slug conflict reveals only `slug_taken`
 * (the byte-exact body is asserted), and an unverified account is refused. Every test uses its OWN user, so the
 * per-user limiter (5 per hour) never interferes; no test here sends more than 4 requests as one user.
 */
const next = addressBook(25);
let stack: Stack;
beforeAll(async () => {
  stack = await openStack();
});
afterAll(async () => {
  await stack.close();
});

const slugOf = (): string => `n08-${randomBytes(6).toString('hex')}`;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('N08: the body cannot name an org, an id or an owner', () => {
  it('id, orgId and ownerId (alone and together) are 400 invalid_body; an EXISTING org gains no member and nothing is written', async () => {
    const victimOwner = await signedInUser(stack, next());
    const made = await postOrg(stack, victimOwner, { slug: slugOf(), name: 'Victim org' });
    expect(made.status, 'setup: the victim org was created').toBe(201);
    const victimId = (parseJson(made) as { org: { id: string } }).org.id;
    const victimBefore = await orgCreationRowsByUrl(stack.db.ownerUrl, victimId);
    expect(victimBefore.memberships).toHaveLength(1);

    const attacker = await signedInUser(stack, next());
    const before = await snapshot(stack);
    const nowhere = freshId();
    const variants: Record<string, unknown>[] = [
      { id: victimId },
      { orgId: victimId },
      { ownerId: attacker.userId },
      { id: nowhere, orgId: victimId, ownerId: attacker.userId },
    ];
    for (const extra of variants) {
      const res = await postOrg(stack, attacker, { slug: slugOf(), name: 'Aimed', ...extra });
      expect(res.status, JSON.stringify(Object.keys(extra))).toBe(400);
      expect(res.text).toBe(exactError('invalid_body', res));
    }
    expect(await snapshot(stack), 'nothing was written by any rejected body').toEqual(before);
    expect(await orgCreationRowsByUrl(stack.db.ownerUrl, victimId)).toEqual(victimBefore);
    expect(
      (await orgCreationRowsByUrl(stack.db.ownerUrl, nowhere)).orgs,
      'no org with a client id',
    ).toEqual([]);
  });

  it('the value rules (slug, name) are 400 invalid_body over HTTP too, and echo nothing', async () => {
    const user = await signedInUser(stack, next());
    const before = await snapshot(stack);
    for (const body of [
      { slug: 'Not A Slug', name: 'ok' },
      { slug: slugOf(), name: '' },
      { slug: 'x'.repeat(65), name: 'ok' },
    ]) {
      const res = await postOrg(stack, user, body);
      expect(res.status, JSON.stringify(body).slice(0, 40)).toBe(400);
      expect(res.text).toBe(exactError('invalid_body', res));
      expect(res.text).not.toContain('Not A Slug');
    }
    expect(await snapshot(stack)).toEqual(before);
  });
});

describe('N08: a success writes exactly one org, one owner membership and two audit events', () => {
  it('201 with the new org and role owner; the id is server-generated; the rows are exactly those of the spec', async () => {
    const user = await signedInUser(stack, next());
    const slug = slugOf();
    const counts = async () => ({
      orgs: await stack.count('orgs'),
      memberships: await stack.count('memberships'),
      audit: await stack.count('audit_events'),
    });
    const before = await counts();
    const supplied = freshId();

    const res = await postOrg(stack, user, { slug, name: 'Created over HTTP' });
    expect(res.status).toBe(201);
    const body = parseJson(res) as {
      org: { id: string; slug: string; name: string };
      role: string;
    };
    expect(Object.keys(body).sort()).toEqual(['org', 'role']);
    expect(Object.keys(body.org).sort()).toEqual(['id', 'name', 'slug']);
    expect(body.role).toBe('owner');
    expect(body.org).toMatchObject({ slug, name: 'Created over HTTP' });
    expect(body.org.id).toMatch(UUID_V7);
    expect(body.org.id, 'never an id the client chose').not.toBe(supplied);
    expect(res.headers['set-cookie']).toBeUndefined();

    const after = await counts();
    expect(after.orgs - before.orgs).toBe(1);
    expect(after.memberships - before.memberships).toBe(1);
    expect(after.audit - before.audit).toBe(2);

    const rows = await orgCreationRowsByUrl(stack.db.ownerUrl, body.org.id);
    expect(rows.orgs).toEqual([{ id: body.org.id, slug, name: 'Created over HTTP' }]);
    expect(rows.memberships).toEqual([
      { userId: user.userId, role: 'owner', createdBy: `user:${user.userId}` },
    ]);
    // Ordered by action: member.added, then org.created.
    expect(rows.audit).toEqual([
      {
        action: 'member.added',
        actor: `user:${user.userId}`,
        targetType: 'membership',
        targetId: expect.stringMatching(UUID_V7) as unknown,
        details: { userId: user.userId, role: 'owner', via: 'org_creation' },
      },
      {
        action: 'org.created',
        actor: `user:${user.userId}`,
        targetType: 'org',
        targetId: body.org.id,
        details: { slug },
      },
    ]);
  });

  it('the creator can read the new org and is its owner (GET /api/orgs/:id)', async () => {
    const user = await signedInUser(stack, next());
    const created = await postOrg(stack, user, { slug: slugOf(), name: 'Readable' });
    expect(created.status, 'setup: the org was created').toBe(201);
    const id = (parseJson(created) as { org: { id: string } }).org.id;
    const read = await stack.request({
      path: `/api/orgs/${id}`,
      headers: { cookie: user.cookie },
      from: user.address,
    });
    expect(read.status).toBe(200);
    const readBody = parseJson(read) as { org: { id: string }; role: string };
    expect(readBody.org.id).toBe(id);
    expect(readBody.role).toBe('owner');
  });
});

describe('N08: a slug conflict reveals only slug_taken (T10 accepted oracle)', () => {
  it('409 with the byte-exact body; nothing about the other org, its owner or the slug; owner and stranger get the same answer', async () => {
    const owner = await signedInUser(stack, next());
    const stranger = await signedInUser(stack, next());
    const slug = slugOf();
    const first = await postOrg(stack, owner, { slug, name: 'Original name MARKER-ORG-NAME' });
    expect(first.status).toBe(201);
    const existing = (parseJson(first) as { org: { id: string } }).org.id;
    const before = await snapshot(stack);

    const fromStranger = await postOrg(stack, stranger, { slug, name: 'Another name' });
    const fromOwner = await postOrg(stack, owner, { slug, name: 'Another name' });

    for (const res of [fromStranger, fromOwner]) {
      expect(res.status).toBe(409);
      // Byte level: the whole body is this string, nothing before, after or in between.
      expect(res.text).toBe(
        `{"error":{"code":"slug_taken","requestId":"${String(res.headers['x-request-id'])}"}}`,
      );
      expect(res.text).toBe(exactError('slug_taken', res));
      expect(Object.keys((parseJson(res) as { error: object }).error).sort()).toEqual([
        'code',
        'requestId',
      ]);
      expect(res.headers.location).toBeUndefined();
      expect(res.headers['set-cookie']).toBeUndefined();
      for (const secret of [
        existing,
        owner.userId,
        owner.email,
        'MARKER-ORG-NAME',
        slug,
        'orgs_slug_unique',
        'duplicate key',
      ]) {
        expect(res.text, `the 409 body leaks ${secret.slice(0, 8)}…`).not.toContain(secret);
      }
      expect(JSON.stringify(res.headers)).not.toContain(existing);
    }
    // The stranger and the owner cannot be told apart: ownership of the slug is not revealed either.
    expect(sameResponse(fromStranger, fromOwner).differences).toEqual([]);
    expect(await snapshot(stack), 'a 409 writes nothing').toEqual(before);
  });
});

describe('N08: an unverified account cannot create an org', () => {
  it('403 email_unverified (byte-exact), nothing written, identity still works; verified again: 201', async () => {
    const user = await signedInUser(stack, next());
    await setEmailVerifiedByUrl(stack.db.ownerUrl, user.userId, false);
    const slug = slugOf();
    const before = await snapshot(stack);

    const res = await postOrg(stack, user, { slug, name: 'Unverified attempt' });
    expect(res.status).toBe(403);
    expect(res.text).toBe(exactError('email_unverified', res));
    expect(await snapshot(stack)).toEqual(before);

    // Re-read on every request (I1): the same cookie now reports the flag as false.
    const me = await stack.request({
      path: '/api/me',
      headers: { cookie: user.cookie },
      from: user.address,
    });
    expect(me.status).toBe(200);
    expect((parseJson(me) as { user: { emailVerified: boolean } }).user.emailVerified).toBe(false);

    await setEmailVerifiedByUrl(stack.db.ownerUrl, user.userId, true);
    const ok = await postOrg(stack, user, { slug, name: 'Verified attempt' });
    expect(ok.status, 'the refused attempt was not charged and not recorded').toBe(201);
  });
});
